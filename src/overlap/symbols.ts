/** Reads the symbols a file defines, and the names it uses, from its syntax. */

import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import wasm from "@vscode/tree-sitter-wasm";
import { FUNCTION_VALUES, type Language, type Role, TYPE_VALUES, WRAPPERS } from "./languages.ts";

type Node = {
  type: string;
  field: string | null;
  /** Source text, for nodes without children. */
  text: string;
  children: Node[];
  parent: Node | undefined;
};

export type FileSymbol = Readonly<{
  /** Dotted path within the file, such as `Store.get`. */
  name: string;
  /** Last part of the name: what users write. */
  short: string;
  /** Name of the type it belongs to, if any. */
  owner: string | undefined;
  /** What users depend on, and the rest. Comments and layout are left out of both. */
  signature: string;
  body: string;
}>;

export type FileFacts = Readonly<{
  symbols: ReadonlyMap<string, FileSymbol>;
  /** Uses of each name, counted by the symbol they appear in ("" outside any symbol). */
  uses: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Names given to parameters and local variables. */
  locals: ReadonlySet<string>;
}>;

/** Grammars the package does not include. See `grammars/README.md`. */
const VENDORED: ReadonlySet<string> = new Set(["kotlin", "lua", "odin", "zig"]);

const parsers = new Map<string, Promise<wasm.Parser>>();
let initialized: Promise<void> | undefined;

function parserFor(grammar: string): Promise<wasm.Parser> {
  let parser = parsers.get(grammar);
  if (!parser) {
    parser = (async () => {
      initialized ??= wasm.Parser.init();
      await initialized;
      const file = VENDORED.has(grammar)
        ? new URL(`../../grammars/tree-sitter-${grammar}.wasm`, import.meta.url)
        : new URL(`./tree-sitter-${grammar}.wasm`, import.meta.resolve("@vscode/tree-sitter-wasm"));
      const language = await wasm.Language.load(fileURLToPath(file));
      const created = new wasm.Parser();
      created.setLanguage(language);
      return created;
    })();
    parsers.set(grammar, parser);
  }
  return parser;
}

/** Copies the tree out of the parser, leaving out comments. */
function copy(cursor: wasm.TreeCursor): Node {
  const root: Node = { type: cursor.nodeType, field: null, text: "", children: [], parent: undefined };
  let parent = root;
  if (!cursor.gotoFirstChild()) return root;
  for (;;) {
    const type = cursor.nodeType;
    const node: Node = { type, field: cursor.currentFieldName, text: "", children: [], parent };
    const comment = type.includes("comment");
    if (!comment) parent.children.push(node);
    if (!comment && cursor.gotoFirstChild()) {
      parent = node;
      continue;
    }
    node.text = cursor.nodeText;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent() || !parent.parent) return root;
      parent = parent.parent;
    }
  }
}

const child = (node: Node, ...fields: string[]) =>
  node.children.find((c) => c.field && fields.includes(c.field));

function* leaves(node: Node, skip?: (node: Node) => boolean): Generator<Node> {
  if (skip?.(node)) return;
  if (node.children.length === 0) yield node;
  else for (const inner of node.children) yield* leaves(inner, skip);
}

const text = (node: Node | undefined, skip?: (node: Node) => boolean): string =>
  node ? Array.from(leaves(node, skip), (leaf) => leaf.text).join(" ") : "";

const isDocstring = (node: Node) =>
  node.type === "expression_statement" && node.children.length === 1 && node.children[0]?.type === "string";

const NAME = /^(\w|[$#@~])[\w$]*[?!]?$/u;

/** The defined name, with the type it belongs to when the syntax gives one. */
function nameOf(node: Node): string[] | undefined {
  if (node.type === "impl_item") {
    const type = text(child(node, "type")).split(" ")[0] ?? "";
    const trait = child(node, "trait");
    return [trait ? `${text(trait).replaceAll(" ", "")} for ${type}` : type];
  }
  let name =
    child(node, "name", "property") ?? (/^assignment/.test(node.type) ? child(node, "left") : undefined);
  if (!name) {
    if (node.type === "const_element") name = node.children[0];
    // Some grammars do not label the name.
    name ??= node.children.find((c) => c.type === "identifier");
    name ??= node.children.find((c) => /^variable_(list|declaration)$/.test(c.type))?.children[0];
    for (let inner = child(node, "declarator"); inner; inner = child(inner, "declarator")) name = inner;
    if (/_specifier$/.test(node.type)) return undefined;
    // C++ wraps some names, as in `int &x`.
    while (
      name &&
      name.children.length > 0 &&
      !/^(qualified_identifier|dot_index_expression)$/.test(name.type)
    )
      name = name.children.at(-1);
  }
  if (/_specifier$/.test(node.type) && !child(node, "body")) return undefined; // only mentions the type
  const parts = text(name)
    .replaceAll(" ", "")
    .split(/::|[.:]/)
    .filter(Boolean);
  if (parts.length === 0 || !parts.every((part) => NAME.test(part))) return undefined;
  const receiver = node.type === "method_declaration" ? child(node, "receiver") : undefined;
  if (receiver) {
    const type = Array.from(leaves(receiver)).find((leaf) => leaf.type === "type_identifier");
    if (type) parts.unshift(type.text);
  }
  return parts;
}

/** The part of a definition its users do not depend on. */
function bodyOf(node: Node, role: Role): Node | undefined {
  if (role === "callable")
    return (
      child(node, "body") ??
      node.children.find((c) => c.type === "function_body") ??
      node.children.find((c) => c.type === "procedure")?.children.find((c) => c.type === "block")
    );
  if (role !== "value") return undefined;
  const equals = node.children.findIndex((c) => c.text === "=");
  const value =
    child(node, "value", "right") ??
    node.children.find((c) => c.type === "expression_list") ??
    (equals < 0 ? undefined : node.children[equals + 1]);
  const only = value?.type === "expression_list" && value.children.length === 1 ? value.children[0] : value;
  return only && FUNCTION_VALUES.has(only.type) ? child(only, "body") : only;
}

const LOCAL_FIELDS = ["name", "pattern", "left", "declarator"];
const LOCAL_PARENTS =
  /^(variable_declarator|let_declaration|assignment|short_var_declaration|init_declarator|.*parameter(_declaration)?)$/;

function scriptOnly(source: string): string {
  const blank = (part: string) => part.replace(/[^\n]/g, " ");
  let result = "";
  let position = 0;
  for (const match of source.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>/gi)) {
    const start = match.index + (match[1]?.length ?? 0);
    const end = start + (match[2]?.length ?? 0);
    result += blank(source.slice(position, start)) + source.slice(start, end);
    position = end;
  }
  return result + blank(source.slice(position));
}

const CACHED_FILES = 1_000;
const cache = new Map<string, Promise<FileFacts>>();

/** Running work is compared repeatedly while few of its files change, so results are kept. */
export function readFacts(source: string, language: Language): Promise<FileFacts> {
  const id = `${language.grammar}:${createHash("sha256").update(source).digest("base64")}`;
  const facts = cache.get(id) ?? parseFacts(source, language);
  cache.delete(id);
  cache.set(id, facts);
  facts.catch(() => cache.delete(id));
  const [oldest] = cache.keys();
  if (cache.size > CACHED_FILES && oldest) cache.delete(oldest);
  return facts;
}

async function parseFacts(source: string, language: Language): Promise<FileFacts> {
  const symbols = new Map<string, FileSymbol>();
  const uses = new Map<string, Map<string, number>>();
  const locals = new Set<string>();
  const facts = { symbols, uses, locals };
  if (!source.trim()) return facts;

  const parser = await parserFor(language.grammar);
  const tree = parser.parse(language.embedded ? scriptOnly(source) : source);
  if (!tree) return facts;
  const cursor = tree.walk();
  const root = copy(cursor);
  cursor.delete();
  tree.delete();

  const definitions = new Map<Node, string>();
  const wrapped = new Set<Node>(); // definitions with the syntax around them
  const definedNames = new Set<Node>();

  const define = (node: Node, role: Role, path: string[]) => {
    let outer = node;
    while (outer.parent && WRAPPERS.has(outer.parent.type) && !definitions.has(outer.parent))
      outer = outer.parent;
    wrapped.add(outer);
    const name = path.join(".");
    const body = bodyOf(node, role);
    pending.push(() => {
      const other = (inner: Node) =>
        (inner !== node && inner !== outer && (definitions.has(inner) || wrapped.has(inner))) ||
        isDocstring(inner);
      const signature = text(outer, (inner) => inner === body || other(inner));
      const existing = symbols.get(name); // overloads and reopened types share a name
      symbols.set(name, {
        name,
        short: path.at(-1) ?? name,
        owner: path.at(-2)?.split(" ").at(-1),
        signature: existing ? `${existing.signature}\n${signature}` : signature,
        body: `${existing?.body ?? ""}\n${text(body, other)}`,
      });
    });
  };
  const pending: (() => void)[] = [];

  const visit = (node: Node, path: string[]) => {
    let role = Object.hasOwn(language.symbols, node.type) ? language.symbols[node.type] : undefined;
    if (role === "value" && node.children.some((c) => TYPE_VALUES.has(c.type))) role = "type";
    const name = role && nameOf(node);
    let inside = path;
    if (role && name) {
      inside = [...path, ...name];
      if (role !== "scope") {
        definitions.set(node, inside.join("."));
        define(node, role, inside);
        const own = child(node, "name", "property", "left", "declarator");
        if (own) for (const leaf of leaves(own)) definedNames.add(leaf);
      }
      if (role === "callable") return;
    }
    if (FUNCTION_VALUES.has(node.type)) return;
    for (const inner of node.children) visit(inner, inside);
  };
  visit(root, []);
  for (const finish of pending) finish();

  const collect = (node: Node, enclosing: string) => {
    const symbol = definitions.get(node) ?? enclosing;
    if (node.children.length === 0) {
      const { type, field, parent } = node;
      if (definedNames.has(node) || !/(identifier|^constant|^name|^word|pattern)$/.test(type)) return;
      if (field && LOCAL_FIELDS.includes(field) && parent && LOCAL_PARENTS.test(parent.type))
        locals.add(node.text);
      else {
        const counts = uses.get(node.text) ?? new Map<string, number>();
        counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
        uses.set(node.text, counts);
      }
    }
    for (const inner of node.children) collect(inner, symbol);
  };
  collect(root, "");
  return facts;
}
