/** Parses source text into a tree that can be kept, read synchronously and walked in both directions. */
import { fileURLToPath } from "node:url";
import wasm from "@vscode/tree-sitter-wasm";

export type Node = {
  type: string;
  field: string | null;
  /** Source text, for nodes without children. */
  text: string;
  children: Node[];
  parent: Node | undefined;
};

/** Grammars the package does not include. See `grammars/README.md`. */
const VENDORED: ReadonlySet<string> = new Set(["kotlin", "lua", "odin", "zig"]);

const loading = new Map<string, Promise<void>>();
const parsers = new Map<string, wasm.Parser>();
let initialized: Promise<void> | undefined;

/** Must have completed before anything is parsed with the grammar. */
export function loadGrammar(grammar: string): Promise<void> {
  let loaded = loading.get(grammar);
  if (!loaded) {
    loaded = (async () => {
      initialized ??= wasm.Parser.init();
      await initialized;
      const file = VENDORED.has(grammar)
        ? new URL(`../../grammars/tree-sitter-${grammar}.wasm`, import.meta.url)
        : new URL(`./tree-sitter-${grammar}.wasm`, import.meta.resolve("@vscode/tree-sitter-wasm"));
      const language = await wasm.Language.load(fileURLToPath(file));
      const parser = new wasm.Parser();
      parser.setLanguage(language);
      parsers.set(grammar, parser);
    })();
    loading.set(grammar, loaded);
  }
  return loaded;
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

export function parse(source: string, grammar: string): Node {
  const parser = parsers.get(grammar);
  if (!parser) throw new Error(`the ${grammar} grammar is not loaded`);
  const tree = parser.parse(source);
  if (!tree) throw new Error(`the ${grammar} parser gave no result`);
  const cursor = tree.walk();
  try {
    return copy(cursor);
  } finally {
    cursor.delete();
    tree.delete();
  }
}

/** Blanks everything but the contents of <script> elements, keeping lines in place. */
export function scriptOnly(source: string): string {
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

export const child = (node: Node | undefined, ...fields: string[]): Node | undefined =>
  node?.children.find((c) => c.field && fields.includes(c.field));

export const childOf = (node: Node | undefined, ...types: string[]): Node | undefined =>
  node?.children.find((c) => types.includes(c.type));

export function leaves(node: Node, skip?: (node: Node) => boolean, found: Node[] = []): Node[] {
  if (skip?.(node)) return found;
  if (node.children.length === 0) found.push(node);
  else for (const inner of node.children) leaves(inner, skip, found);
  return found;
}

/** The node's tokens, separated by spaces. */
export const text = (node: Node | undefined, skip?: (node: Node) => boolean): string =>
  node ? Array.from(leaves(node, skip), (leaf) => leaf.text).join(" ") : "";

/** The node's tokens without anything between them: how a name or path is written. */
export const compact = (node: Node | undefined): string => (node ? text(node).replaceAll(" ", "") : "");

export function closest(node: Node | undefined, test: (node: Node) => boolean): Node | undefined {
  let at = node;
  while (at && !test(at)) at = at.parent;
  return at;
}

export const isInside = (node: Node, outer: Node): boolean =>
  closest(node, (at) => at === outer) !== undefined;
