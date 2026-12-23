/**
 * TypeScript, JavaScript, Svelte and Vue: the TypeScript compiler finds what each name refers to, reading the
 * files of a Git tree. Installed packages are not in the tree, so what comes from them is unknown here.
 */
import { dirname } from "node:path";
import ts from "typescript";
import type { Call, Use, Written } from "./contract.ts";
import { languageOf } from "./languages.ts";
import type { Entity, Finder, Reference, Role } from "./resolver.ts";
import type { Find } from "./rules/index.ts";
import { scriptOnly } from "./syntax.ts";
import { baseName, directoryOf, joinPath, type Tree } from "./tree.ts";

const ROOT = "/tree/";
const COMPONENT = /\.(svelte|vue)$/;
const SCRIPT = /\.([cm]?[jt]s|[jt]sx)$/;

const libraries = new Map<string, ts.SourceFile | undefined>();

/** The path in the tree of a file the compiler asks for. Components look like TypeScript files to it. */
function treePath(tree: Tree, name: string): string | undefined {
  if (!name.startsWith(ROOT)) return undefined;
  const path = name.slice(ROOT.length);
  if (tree.has(path)) return path;
  const component = path.replace(/\.ts$/, "");
  return COMPONENT.test(component) && tree.has(component) ? component : undefined;
}

const compilerPath = (path: string) => `${ROOT}${path}${COMPONENT.test(path) ? ".ts" : ""}`;

const directories = (tree: Tree) =>
  tree.remember("directories", () => {
    const found = new Set<string>([""]);
    for (const path of tree.paths())
      for (let at = directoryOf(path); !found.has(at); at = directoryOf(at)) found.add(at);
    return found;
  });

const readText = (tree: Tree, name: string): string | undefined => {
  const path = treePath(tree, name);
  const text = path === undefined ? undefined : tree.text(path);
  return path && COMPONENT.test(path) && text !== undefined ? scriptOnly(text) : text;
};

type Json = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

function manifest(tree: Tree, path: string): Json {
  const { config } = ts.parseConfigFileTextToJson(path, tree.text(path) ?? "") as { config?: unknown };
  return isObject(config) ? config : {};
}

/** Packages of this repository that are installed by linking, and the file each is imported from. */
const linkedPackages = (tree: Tree) =>
  tree.remember("packages", () => {
    const paths: Record<string, string[]> = {};
    const packages = [...tree.paths()]
      .filter((path) => baseName(path) === "package.json")
      .map((path) => ({ directory: directoryOf(path), content: manifest(tree, path) }));
    const isLinked = (name: string) =>
      packages.some(({ content }) =>
        ["dependencies", "devDependencies", "peerDependencies"].some((kind) => {
          const wanted = content[kind];
          const version = isObject(wanted) ? wanted[name] : undefined;
          return typeof version === "string" && /^(workspace|file|link):/.test(version);
        }),
      ) || packages.some(({ content }) => content.workspaces !== undefined);
    for (const { directory, content } of packages) {
      const { name } = content;
      if (typeof name !== "string" || paths[name] || !isLinked(name)) continue;
      const entries: string[] = [];
      const collect = (value: unknown) => {
        if (typeof value === "string") entries.push(value);
        else if (isObject(value)) Object.values(value).forEach(collect);
      };
      const { exports } = content;
      collect(isObject(exports) && "." in exports ? exports["."] : exports);
      for (const field of ["svelte", "types", "module", "main"]) collect(content[field]);
      entries.push("src/index.ts", "index.ts", "index.js");
      const entry = entries
        .map((path) => joinPath(directory, path))
        .find((path) => path !== undefined && tree.has(path) && languageOf(path)?.family === "script");
      if (entry) paths[name] = [ROOT + entry];
    }
    return paths;
  });

function optionsFor(tree: Tree, directory: string): ts.CompilerOptions {
  const fixed: ts.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    // Files without imports do not see each other.
    moduleDetection: ts.ModuleDetectionKind.Force,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowArbitraryExtensions: true,
    allowImportingTsExtensions: true,
    jsx: ts.JsxEmit.Preserve,
  };
  let at = directory;
  let config: string | undefined;
  for (;;) {
    config = ["tsconfig.json", "jsconfig.json"].map((n) => joinPath(at, n) ?? "").find((p) => tree.has(p));
    if (config || !at) break;
    at = directoryOf(at);
  }
  const base = ROOT + (config ? directoryOf(config) : "");
  const own: ts.CompilerOptions = config
    ? ts.parseJsonConfigFileContent(
        manifest(tree, config),
        {
          useCaseSensitiveFileNames: true,
          readDirectory: () => [],
          fileExists: (name) => treePath(tree, name) !== undefined,
          readFile: (name) => readText(tree, name),
        },
        base,
      ).options
    : {};
  const paths: Record<string, string[]> = { ...linkedPackages(tree) };
  // SvelteKit defines this alias in a file it generates.
  let kit = directory;
  while (kit && !tree.has(`${kit}/svelte.config.js`)) kit = directoryOf(kit);
  if (tree.has(joinPath(kit, "svelte.config.js") ?? "")) {
    const library = `${ROOT}${kit ? `${kit}/` : ""}src/lib`;
    paths.$lib = [library];
    paths["$lib/*"] = [`${library}/*`];
  }
  const from = own.baseUrl ?? (typeof own.pathsBasePath === "string" ? own.pathsBasePath : base);
  for (const [name, targets] of Object.entries(own.paths ?? {}))
    paths[name] = targets.map((target) => (target.startsWith("/") ? target : `${from}/${target}`));
  const { baseUrl, rootDirs } = own;
  return { ...fixed, paths, ...(baseUrl ? { baseUrl } : {}), ...(rootDirs ? { rootDirs } : {}) };
}

function hostFor(tree: Tree, options: ts.CompilerOptions): ts.CompilerHost {
  const libraryDirectory = dirname(ts.getDefaultLibFilePath(options));
  const isLibrary = (name: string) => name.startsWith(`${libraryDirectory}/`);
  return {
    fileExists: (name) => treePath(tree, name) !== undefined || (isLibrary(name) && ts.sys.fileExists(name)),
    readFile: (name) => (isLibrary(name) ? ts.sys.readFile(name) : readText(tree, name)),
    directoryExists: (name) =>
      `${name}/`.startsWith(ROOT) && directories(tree).has(`${name}/`.slice(ROOT.length).replace(/\/+$/, "")),
    getDirectories: () => [],
    getSourceFile(name, languageVersion) {
      const parse = (text: string | undefined) =>
        text === undefined ? undefined : ts.createSourceFile(name, text, languageVersion, true);
      if (isLibrary(name)) {
        if (!libraries.has(name)) libraries.set(name, parse(ts.sys.readFile(name)));
        return libraries.get(name);
      }
      const path = treePath(tree, name);
      return path === undefined
        ? undefined
        : tree.shared(`compiler ${name} ${tree.blob(path)}`, () => parse(readText(tree, name)));
    },
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getCurrentDirectory: () => ROOT,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    writeFile: () => {},
  };
}

const isFunction = (node: ts.Node) => ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node);

/** The path `symbols.ts` gives a declaration. Undefined if it is local to a function. */
function pathOf(declaration: ts.Node): string | undefined {
  const parts: string[] = [];
  for (let at = declaration; !ts.isSourceFile(at); at = at.parent) {
    if (at !== declaration && isFunction(at)) return undefined;
    const isNamed =
      ts.isClassLike(at) ||
      ts.isInterfaceDeclaration(at) ||
      ts.isTypeAliasDeclaration(at) ||
      ts.isEnumDeclaration(at) ||
      ts.isEnumMember(at) ||
      ts.isModuleDeclaration(at) ||
      ts.isVariableDeclaration(at) ||
      ts.isFunctionDeclaration(at) ||
      ts.isClassElement(at) ||
      ts.isTypeElement(at) ||
      ts.isMethodDeclaration(at);
    if (at === declaration && !isNamed) return undefined;
    if (!isNamed) continue;
    const { name } = at as ts.NamedDeclaration;
    if (!name || !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name))) return undefined;
    parts.unshift(name.text);
  }
  return parts.join(".");
}

class ScriptFinder implements Finder {
  readonly #tree: Tree;
  readonly #earlier: Tree | undefined;
  readonly #paths: readonly string[];
  /** By their options: one program answers for every file that shares them. */
  readonly #programs = new Map<string, ts.Program>();

  constructor(tree: Tree, paths: readonly string[], earlier?: Tree) {
    this.#tree = tree;
    this.#paths = paths;
    this.#earlier = earlier;
  }

  #program(path: string): ts.Program {
    const optionsOf = (file: string) =>
      this.#tree.remember(`options ${directoryOf(file)}`, () => {
        const options = optionsFor(this.#tree, directoryOf(file));
        return { options, id: JSON.stringify(options) };
      });
    const { options, id } = optionsOf(path);
    let program = this.#programs.get(id);
    if (!program) {
      const ambient = [...this.#tree.paths()].filter((other) => other.endsWith(".d.ts"));
      const same = this.#paths.filter((other) => this.#tree.has(other) && optionsOf(other).id === id);
      const rootNames = [...new Set([path, ...same, ...ambient])].map(compilerPath);
      program = ts.createProgram({ rootNames, options, host: hostFor(this.#tree, options) });
      this.#programs.set(id, program);
    }
    return program;
  }

  references(path: string, names: ReadonlySet<string>): Reference[] {
    if (!this.#tree.has(path) || !(SCRIPT.test(path) || COMPONENT.test(path))) return [];
    const program = this.#program(path);
    const source = program.getSourceFile(compilerPath(path));
    if (!source) return [];
    const checker = program.getTypeChecker();
    const found: Reference[] = [];
    // An import can give it another name here.
    const wanted = new Map([...names].map((name) => [name, name]));
    for (const statement of source.statements) {
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const { name, propertyName } of bindings.elements)
        if (propertyName && names.has(propertyName.text)) wanted.set(name.text, propertyName.text);
    }
    const visit = (node: ts.Node, place: string) => {
      let inside = place;
      if (ts.isDeclarationStatement(node) || ts.isClassElement(node) || ts.isVariableDeclaration(node))
        inside = pathOf(node) || place;
      const name = ts.isIdentifier(node) ? wanted.get(node.text) : undefined;
      if (ts.isIdentifier(node) && name !== undefined) {
        const reference = this.#reference(node, checker, source);
        if (reference) found.push({ ...reference, name, place: inside });
      }
      if (ts.isObjectLiteralExpression(node)) {
        const made = this.#literal(node, checker);
        if (made && names.has(made.name)) found.push({ ...made, place: inside });
      }
      ts.forEachChild(node, (inner) => visit(inner, inside));
    };
    visit(source, "");
    return found;
  }

  /** An object written out where a type of this repository is expected. */
  #literal(node: ts.ObjectLiteralExpression, checker: ts.TypeChecker) {
    if (node.properties.some((property) => ts.isSpreadAssignment(property))) return undefined;
    // `{ … } as Box` may leave things out.
    if (ts.findAncestor(node, isAsserted)) return undefined;
    const type = checker.getContextualType(node);
    const symbol = type?.aliasSymbol ?? type?.symbol;
    if (!symbol || type?.aliasTypeArguments) return undefined;
    const target = this.#declared(symbol);
    const properties = node.properties.map((property) => property.name?.getText() ?? "").join(" ");
    const labels = node.properties.map((property) => property.name?.getText() ?? "");
    const call: Call = { given: 0, labels, written: [], isResultUsed: true };
    const use: Use = { call, next: undefined, isAwaited: false, isType: false };
    return { name: symbol.name, written: `{ ${properties} }`, role: "construct" as Role, target, use };
  }

  #reference(node: ts.Identifier, checker: ts.TypeChecker, source: ts.SourceFile) {
    const { parent } = node;
    let symbol = checker.getSymbolAtLocation(node);
    if (ts.isShorthandPropertyAssignment(parent)) symbol = checker.getShorthandAssignmentValueSymbol(parent);
    else if (ts.isBindingElement(parent) && !parent.propertyName && parent.name === node) {
      symbol = checker.getTypeAtLocation(parent.parent).getProperty(node.text);
    } else if (symbol?.declarations?.some((d) => ts.getNameOfDeclaration(d as ts.Declaration) === node)) {
      const isImport =
        ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isExportSpecifier(parent);
      if (!isImport) return undefined;
    }
    const access = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : undefined;
    let whole: ts.Node = access ?? node;
    if (ts.isQualifiedName(parent) && parent.right === node) whole = parent;
    if (ts.isBindingElement(parent)) whole = parent.parent; // not the variables it introduces
    return {
      written: whole.getText(source).slice(0, 500),
      role: this.#role(whole),
      target: this.#target(node, symbol, access, checker),
      use: this.#useOf(whole),
      isImport: ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isExportSpecifier(parent),
    };
  }

  #useOf(node: ts.Node): Use {
    const call = this.#callOf(node);
    let whole = call ? node.parent : node;
    const climb = () => {
      while (ts.isParenthesizedExpression(whole.parent) || ts.isNonNullExpression(whole.parent))
        whole = whole.parent;
    };
    climb();
    const isAwaited = ts.isAwaitExpression(whole.parent);
    if (isAwaited) whole = whole.parent;
    climb();
    const { parent } = whole;
    const isObject = ts.isPropertyAccessExpression(parent) && parent.expression === whole;
    const next = isObject ? parent.name.text : undefined;
    return { call, next, isAwaited, isType: ts.isTypeReferenceNode(parent) && parent.typeName === whole };
  }

  #callOf(whole: ts.Node): Call | undefined {
    const { parent } = whole;
    if (!(ts.isCallExpression(parent) || ts.isNewExpression(parent)) || parent.expression !== whole)
      return undefined;
    const given = parent.arguments ?? [];
    if (given.some(ts.isSpreadElement)) return "unknown";
    const around = ts.isAwaitExpression(parent.parent) ? parent.parent.parent : parent.parent;
    const isResultUsed = !ts.isExpressionStatement(around);
    return { given: given.length, labels: [], written: given.map(writtenAs), isResultUsed };
  }

  #role(whole: ts.Node): Role {
    const { parent } = whole;
    if (ts.isNewExpression(parent) && parent.expression === whole) return "construct";
    const isClause = ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent);
    return isClause && ts.isClassLike(parent.parent.parent) ? "implement" : "use";
  }

  #declared(symbol: ts.Symbol): Entity {
    const [declaration, ...others] = symbol.declarations ?? [];
    if (!declaration || others.length > 0) return undefined;
    const path = treePath(this.#tree, declaration.getSourceFile().fileName);
    const name = pathOf(declaration);
    const file = path === undefined ? undefined : this.#tree.file(path);
    const [found, node] = [file?.symbols.get(name ?? ""), file?.nodes.get(name ?? "")];
    if (!file || !found || !node || found.parts.length > 1) return undefined;
    return { kind: "symbol", decl: { file, symbol: found, node } };
  }

  #target(
    node: ts.Identifier,
    symbol: ts.Symbol | undefined,
    access: ts.PropertyAccessExpression | undefined,
    checker: ts.TypeChecker,
  ): Entity {
    if (!symbol) {
      if (!access) return ts.isBindingElement(node.parent) ? undefined : "missing";
      const type = checker.getTypeAtLocation(access.expression);
      const isKnown = (type.flags & ts.TypeFlags.Object) !== 0 && type.getStringIndexType() === undefined;
      if (!isKnown) return undefined;
      const module = type.symbol?.declarations?.find(ts.isSourceFile);
      return module && !this.#isWhole(module, checker) ? undefined : "missing";
    }
    if ((symbol.flags & ts.SymbolFlags.Alias) === 0) return this.#declared(symbol);
    const target = checker.getAliasedSymbol(symbol);
    if ((target.declarations ?? []).length > 0) return this.#declared(target);
    // The import leads nowhere: either the module is not here, or it does not export the name.
    const statement = symbol.declarations?.[0] && ts.findAncestor(symbol.declarations[0], isImporting);
    const specifier = statement?.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) return undefined;
    const module = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    if (module) return this.#isWhole(module, checker) ? "missing" : undefined;
    return this.#wasHere(specifier) ? "missing" : undefined;
  }

  /** Whether everything a module exports is known. */
  #isWhole(module: ts.SourceFile, checker: ts.TypeChecker, seen = new Set<ts.SourceFile>()): boolean {
    if (seen.has(module)) return true;
    seen.add(module);
    return module.statements.every((statement) => {
      if (ts.isExportAssignment(statement) && statement.isExportEquals) return false;
      if (!ts.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier)
        return true;
      const next = checker
        .getSymbolAtLocation(statement.moduleSpecifier)
        ?.declarations?.find(ts.isSourceFile);
      return next !== undefined && this.#isWhole(next, checker, seen);
    });
  }

  #wasHere(specifier: ts.StringLiteral): boolean {
    const tree = this.#earlier;
    if (!tree) return false;
    const from = specifier.getSourceFile().fileName;
    const options = optionsFor(tree, directoryOf(from.slice(ROOT.length)));
    const { resolvedModule } = ts.resolveModuleName(specifier.text, from, options, hostFor(tree, options));
    return resolvedModule !== undefined;
  }
}

function writtenAs(argument: ts.Expression): Written {
  if (ts.isStringLiteralLike(argument) || ts.isTemplateExpression(argument)) return "text";
  if (ts.isNumericLiteral(argument)) return "number";
  const { kind } = argument;
  return kind === ts.SyntaxKind.TrueKeyword || kind === ts.SyntaxKind.FalseKeyword ? "bool" : undefined;
}

/** Where the search for an assertion around a literal ends. */
function isAsserted(node: ts.Node): boolean | "quit" {
  if (ts.isAssertionExpression(node)) return !ts.isConstTypeReference(node.type);
  return ts.isStatement(node) || ts.isFunctionLike(node) ? "quit" : false;
}

const isImporting = (node: ts.Node): node is ts.ImportDeclaration | ts.ExportDeclaration =>
  ts.isImportDeclaration(node) || ts.isExportDeclaration(node);

export const find: Find = (tree, paths, earlier) => new ScriptFinder(tree, paths, earlier);
