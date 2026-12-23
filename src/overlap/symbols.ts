/** Reads the symbols a file defines, and the names it mentions, from its syntax. */
import { createHash } from "node:crypto";
import { type Contract, contentsOf, contractOf, fieldsOf, parametersIn } from "./contract.ts";
import { FUNCTION_VALUES, type Language, type Role, TYPE_VALUES, WRAPPERS } from "./languages.ts";
import {
  child,
  childOf,
  compact,
  leaves,
  loadGrammar,
  type Node,
  parse,
  scriptOnly,
  text,
} from "./syntax.ts";

export type FileSymbol = Readonly<{
  /** Dotted path within the file, such as `Store.get`. */
  name: string;
  /** Last part of the name: what users write. */
  short: string;
  role: Role;
  /** What users depend on, and the rest. Comments and layout are left out of both. */
  signature: string;
  body: string;
  contract: Contract;
  needs: Needs;
  /** Each definition of the name, when there are several: overloads and reopened types. */
  parts: readonly string[];
}>;

/** What a type asks of the code that makes one, implements it or lists its cases. */
export type Needs = Readonly<{
  /** Undefined if it is not known. */
  construct: Contract | undefined;
  /** Members to define, by name. */
  implement: Readonly<Record<string, Contract>>;
  match: readonly string[];
}>;
const NOTHING: Needs = { construct: undefined, implement: {}, match: [] };

export type FileFacts = Readonly<{
  symbols: ReadonlyMap<string, FileSymbol>;
  /** How often the file mentions each name, other than to define it. */
  mentions: ReadonlyMap<string, number>;
}>;

/** A parsed file. Trees are large, so these are not kept. */
export type Analysis = FileFacts &
  Readonly<{
    root: Node;
    /** The definition of each symbol that has only one. */
    nodes: ReadonlyMap<string, Node>;
    /** The name of each definition. */
    names: ReadonlyMap<Node, string>;
    /** Leaves that name what is being defined. */
    defining: ReadonlySet<Node>;
  }>;

const isDocstring = (node: Node) =>
  node.type === "expression_statement" && node.children.length === 1 && node.children[0]?.type === "string";

const NAME = /^(\w|[$#@~])[\w$]*[?!]?$/u;
export const IDENTIFIER: RegExp = /(identifier|^constant|^name|^word|pattern|implicit_parameter)$/;
const CONSTRUCTORS = ["constructor", "__init__", "__construct", "initialize"];

/** `Q` for `m::Q<T>`. */
function typeName(node: Node | undefined): string {
  const inner = child(node, "type") ?? child(node, "name");
  return inner ? typeName(inner) : (text(node).split(" ").at(-1) ?? "");
}

/** The leaves naming what a node defines, and the path they stand for. */
function namesOf(node: Node): { path: string[]; leaves: Node[] }[] {
  if (node.type === "impl_item") {
    const type = typeName(child(node, "type"));
    const trait = child(node, "trait");
    return [{ path: [trait ? `${text(trait).replaceAll(" ", "")} for ${type}` : type], leaves: [] }];
  }
  if (/_specifier$/.test(node.type) && !child(node, "body")) return []; // only mentions the type
  let found = node.children.filter((c) => c.field === "name" || c.field === "property");
  if (node.type === "field") found = node.children.filter((c) => c.type === "identifier");
  else if (!/^(field_declaration|const_spec|var_spec)$/.test(node.type)) found.splice(1);
  const left = /^assignment/.test(node.type) ? child(node, "left") : undefined;
  if (found.length === 0 && left) found = [left];
  if (found.length === 0) {
    let name = node.type === "const_element" ? node.children[0] : undefined;
    // Some grammars do not label the name.
    name ??= childOf(node, "identifier");
    name ??= childOf(node, "variable_list", "variable_declaration")?.children[0];
    for (let inner = child(node, "declarator"); inner; inner = child(inner, "declarator")) name = inner;
    if (/_specifier$/.test(node.type)) return [];
    // C++ wraps some names, as in `int &x`.
    while (
      name &&
      name.children.length > 0 &&
      !/^(qualified_identifier|dot_index_expression)$/.test(name.type)
    )
      name = name.children.at(-1);
    if (name) found = [name];
  }
  const receiver = node.type === "method_declaration" ? child(node, "receiver") : undefined;
  const owner = receiver && Array.from(leaves(receiver)).find((leaf) => leaf.type === "type_identifier");
  return found.flatMap((name) => {
    const path = text(name)
      .replaceAll(" ", "")
      .split(/::|[.:]/)
      .filter(Boolean);
    if (path.length === 0 || !path.every((part) => NAME.test(part))) return [];
    return [{ path: owner ? [owner.text, ...path] : path, leaves: [...leaves(name)] }];
  });
}

/** The part of a definition that is not its signature. */
export function bodyOf(node: Node, role: Role): Node | undefined {
  if (role === "callable")
    return (
      child(node, "body") ??
      childOf(node, "function_body") ??
      childOf(childOf(node, "procedure"), "block") ??
      undefined
    );
  if (role === "type") {
    const value = childOf(node, ...TYPE_VALUES) ?? child(node, "value", "type");
    return (
      child(node, "body") ??
      childOf(node, "class_body", "enum_class_body") ??
      (value && MEMBERS.has(value.type) ? value : undefined)
    );
  }
  if (role !== "value") return undefined;
  // What a C# property does when it is read or written.
  if (child(node, "accessors")) return child(node, "accessors");
  const equals = node.children.findIndex((c) => c.text === "=");
  const value =
    child(node, "value", "right") ??
    childOf(node, "expression_list") ??
    (equals < 0 ? undefined : node.children[equals + 1]);
  const only = value?.type === "expression_list" && value.children.length === 1 ? value.children[0] : value;
  return only && FUNCTION_VALUES.has(only.type) ? child(only, "body") : only;
}

/** Values of a type's definition that list its members. */
const MEMBERS: ReadonlySet<string> = new Set([
  ...TYPE_VALUES,
  "object_type",
  "struct_type",
  "interface_type",
]);

const isAbstract = (node: Node) =>
  /_signature(_item)?$/.test(node.type) || Array.from(leaves(node)).some((leaf) => leaf.text === "abstract");

/** Read from the syntax of a type. What a constructor asks for is added when it is found. */
function needsOf(node: Node, family: string): Needs {
  const body = bodyOf(node, "type");
  // What is only there under some condition is not asked of everyone.
  const members = (body?.children ?? []).filter((_, index, all) => {
    for (let at = index - 1; all[at]?.type === "attribute_item"; at--)
      if (/^#\[cfg\b/.test(compact(all[at]))) return false;
    return true;
  });
  const required = (nodes: Node[]) =>
    Object.fromEntries(
      nodes.flatMap((member) =>
        namesOf(member).map(({ path, leaves: own }) => [
          path.join("."),
          contractOf(
            member,
            family,
            "callable",
            new Set(own),
            (inner) => inner === bodyOf(member, "callable"),
          ),
        ]),
      ),
    );
  switch (node.type) {
    case "class_definition": {
      const fields = members.flatMap(({ children: [field] }) =>
        field?.type === "assignment" && child(field, "type") ? [field] : [],
      );
      const isRecord = /@ (\w+ \. )?dataclass\b/.test(node.parent ? text(node.parent.children[0]) : "");
      // A parent's fields come first, and fields can be left out of the constructor.
      const isKnown =
        isRecord && !child(node, "superclasses") && !/\b(field|KW_ONLY|ClassVar)\b/.test(text(body));
      return isKnown ? { ...NOTHING, construct: fieldsOf(fields) } : NOTHING;
    }
    case "struct_item":
      return { ...NOTHING, construct: contentsOf(body) };
    case "enum_item":
      return {
        ...NOTHING,
        match: members.flatMap((m) => (m.type === "enum_variant" ? [text(child(m, "name"))] : [])),
      };
    case "trait_item":
      return { ...NOTHING, implement: required(members.filter((m) => m.type === "function_signature_item")) };
    case "variable_declaration": // Zig
      return { ...NOTHING, construct: fieldsOf(members.filter((m) => m.type === "container_field")) };
  }
  if (family === "script") {
    const missing = members.filter((m) => isAbstract(m) && !childOf(m, "?"));
    const isShape = body?.type === "object_type" || body?.type === "interface_body";
    const fields = members
      .filter(isAbstract)
      .map((m) => ({ name: text(child(m, "name")), isOptional: childOf(m, "?") !== undefined }));
    const parameters = fields.map((field) => ({ ...field, type: "", isRest: false, isNamed: true }));
    // Others it extends ask for more.
    const construct =
      isShape && !childOf(node, "extends_type_clause") ? { ...fieldsOf([]), parameters } : undefined;
    return { ...NOTHING, implement: required(missing), construct };
  }
  const isInterface = node.type === "interface_declaration" || childOf(node, "interface") !== undefined;
  const isMethod = (m: Node) => /^(method|function)_declaration$/.test(m.type);
  const implement = members.filter(
    (m) => isMethod(m) && (isInterface ? !bodyOf(m, "callable") : isAbstract(m) && !bodyOf(m, "callable")),
  );
  const list = childOf(node, "primary_constructor", "parameter_list", "formal_parameters");
  const hasOthers = members.some((m) => m.type === "secondary_constructor");
  return {
    ...NOTHING,
    construct: hasOthers ? undefined : parametersIn(list),
    implement: required(implement),
  };
}

const CACHED_FILES = 2_000;
const cache = new Map<string, FileFacts>();

/** Running work is compared repeatedly while few of its files change, so results are kept. */
export async function readFacts(source: string, language: Language): Promise<FileFacts> {
  const id = `${language.grammar}:${createHash("sha256").update(source).digest("base64")}`;
  let facts = cache.get(id);
  if (!facts) {
    await loadGrammar(language.grammar);
    const { symbols, mentions } = analyse(source, language);
    facts = { symbols, mentions };
  }
  cache.delete(id);
  cache.set(id, facts);
  const [oldest] = cache.keys();
  if (cache.size > CACHED_FILES && oldest) cache.delete(oldest);
  return facts;
}

/** Its grammar must be loaded. */
export function analyse(source: string, language: Language): Analysis {
  const symbols = new Map<string, FileSymbol>();
  const nodes = new Map<string, Node>();
  const names = new Map<Node, string>();
  const defining = new Set<Node>();
  const mentions = new Map<string, number>();
  const root = parse(language.embedded ? scriptOnly(source) : source, language.grammar);

  const wrapped = new Set<Node>(); // definitions with the syntax around them
  const pending: (() => void)[] = [];
  const define = (node: Node, role: Role, path: string[], own: ReadonlySet<Node>) => {
    let outer = node;
    while (outer.parent && WRAPPERS.has(outer.parent.type) && !names.has(outer.parent)) outer = outer.parent;
    wrapped.add(outer);
    const name = path.join(".");
    const body = bodyOf(node, role);
    pending.push(() => {
      const other = (inner: Node) =>
        (inner !== node && inner !== outer && (names.has(inner) || wrapped.has(inner))) || isDocstring(inner);
      const skip = (inner: Node) => inner === body || other(inner);
      const signature = text(outer, skip);
      // Its type may be written once for several names.
      const contract = contractOf(outer, language.family, role, own, skip);
      const part = { signature, body: text(body, other) };
      const needs = role === "type" ? needsOf(node, language.family) : NOTHING;
      const before = symbols.get(name);
      if (before) nodes.delete(name);
      else nodes.set(name, node);
      const join = (a: string | undefined, b: string) => (a === undefined ? b : `${a}\n${b}`);
      symbols.set(name, {
        name,
        short: path.at(-1) ?? name,
        role,
        signature: join(before?.signature, part.signature),
        body: join(before?.body, part.body),
        contract: before?.contract ?? contract,
        needs: before?.needs ?? needs,
        parts: [...(before?.parts ?? []), `${part.signature}\n${part.body}`],
      });
    });
  };

  const visit = (node: Node, path: string[]) => {
    let role = Object.hasOwn(language.symbols, node.type) ? language.symbols[node.type] : undefined;
    if (role === "value" && node.children.some((c) => TYPE_VALUES.has(c.type))) role = "type";
    // C and C++ declare functions like variables.
    if (role === "value" && child(node, "declarator")?.type === "function_declarator") role = "callable";
    if (node.type === "class_parameter" && !childOf(node, "val", "var")) role = undefined;
    let inside = path;
    for (const name of role ? namesOf(node) : []) {
      inside = [...path, ...name.path];
      if (!role || role === "scope") continue;
      names.set(node, inside.join("."));
      define(node, role, inside, new Set(name.leaves));
      for (const leaf of name.leaves) defining.add(leaf);
    }
    if ((role === "callable" && inside !== path) || FUNCTION_VALUES.has(node.type)) return;
    for (const inner of node.children) visit(inner, inside);
  };
  visit(root, []);
  for (const finish of pending) finish();

  for (const [name, symbol] of symbols) {
    if (symbol.role !== "type") continue;
    const maker = [...CONSTRUCTORS, symbol.short]
      .map((short) => symbols.get(`${name}.${short}`))
      .find((found) => found?.role === "callable");
    if (!maker) continue;
    // With several to choose from, which one a use calls is not known.
    const isOnly = maker.parts.length === 1 && !symbol.needs.construct?.parameters?.length;
    const construct = isOnly || language.family === "python" ? maker.contract : undefined;
    symbols.set(name, { ...symbol, needs: { ...symbol.needs, construct } });
  }
  for (const leaf of leaves(root)) {
    if (IDENTIFIER.test(leaf.type) && !defining.has(leaf))
      mentions.set(leaf.text, (mentions.get(leaf.text) ?? 0) + 1);
  }
  return { symbols, nodes, names, defining, mentions, root };
}
