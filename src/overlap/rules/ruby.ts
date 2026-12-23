import type { Entity, Resolver, Rules } from "../resolver.ts";
import { child, childOf, compact, leaves, type Node } from "../syntax.ts";
import { directoryOf, joinPath, type Tree } from "../tree.ts";
import { definitions, only, orUnknown } from "./declared.ts";
import { rubySupplies } from "./supplied.ts";
import { words } from "./words.ts";

/** Files reached by `require_relative`, directly or not. */
const required = (tree: Tree, path: string): readonly string[] =>
  tree.remember(`requires ${path}`, () => {
    const found = new Set<string>([path]);
    for (const at of found)
      for (const [, wanted = ""] of (tree.text(at) ?? "").matchAll(
        /^\s*require_relative[\s(]+["']([^"'#]+)["']/gm,
      )) {
        const target = joinPath(directoryOf(at), wanted.replace(/\.rb$/, ""));
        if (target !== undefined && tree.has(`${target}.rb`)) found.add(`${target}.rb`);
      }
    return [...found];
  });

const method = (path: string, name: string) => (resolver: Resolver) =>
  only(
    required(resolver.tree, path).flatMap((other) => {
      const file = resolver.tree.file(other);
      return file?.symbols.has(name) ? [{ decl: resolver.declared(file, name) }] : [];
    }),
  );

const spacesAround = (node: Node | undefined): string[] => {
  const names: string[] = [];
  for (let at = node?.parent; at; at = at.parent)
    if (/^(class|module)$/.test(at.type)) names.unshift(compact(child(at, "name")).replaceAll("::", "."));
  return Array.from({ length: names.length + 1 }, (_, i) => names.slice(0, names.length - i).join("."));
};

const constant = (spaces: readonly string[], name: string) => (resolver: Resolver) => {
  const found = definitions(resolver, /\.(rb|rake)$/, name, () => "");
  // A class can be opened again anywhere, so its members are only known if it is defined once.
  return found.length > 1 || found.some(({ space }) => !spaces.includes(space)) ? undefined : only(found);
};

const isNew = (node: Node | undefined) => node?.type === "call" && child(node, "method")?.text === "new";

export const ruby: Rules = {
  uses: words(`call.receiver argument_list binary unary parenthesized_statements return body_statement
    assignment.right superclass scope_resolution.scope if unless while until then else elsif when pair.value array
    interpolation element_reference conditional block_body program operator_assignment.right rescue_modifier if_modifier
    unless_modifier exceptions right_assignment_list optional_parameter.value ensure do begin range splat_argument
    block_argument hash_splat_argument yield case.value method.body`),
  labels: words("hash_key_symbol pair.key simple_symbol"),
  position(leaf) {
    const { parent, field } = leaf;
    if (parent?.type !== "call" || field !== "method") return undefined;
    return child(parent, "receiver") ? "label" : "use";
  },
  blocks: /^(method|singleton_method)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (parent?.type === "assignment" && field === "left") return { value: child(parent, "right") };
    if (parent?.type === "operator_assignment" && field === "left") return {};
    if (/^(for|exception_variable|left_assignment_list|destructured_\w+)$/.test(parent?.type ?? ""))
      return {};
    return /_parameters?$/.test(parent?.type ?? "") && field !== "value" ? {} : undefined;
  },
  member(node) {
    if (node.type === "call") {
      const name = child(node, "method");
      return name && { object: child(node, "receiver"), name };
    }
    const [object, name] = [child(node, "scope"), child(node, "name")];
    return node.type === "scope_resolution" && object && name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "call" ? node : undefined),
  made: (node) => (isNew(node) ? child(node, "receiver") : undefined),
  inner: () => undefined,
  typeOf: () => undefined,
  self: words("self"),
  implicit: true,
  hides: true,
  parents: /^superclass\./,
  parentsOf(type) {
    const mixed = (child(type, "body")?.children ?? []).filter(
      (c) => c.type === "call" && /^(include|extend|prepend)$/.test(child(c, "method")?.text ?? ""),
    );
    const lists = mixed.map((call) => child(call, "arguments"));
    return [child(type, "superclass"), ...lists].flatMap((list) =>
      (list?.children ?? []).filter((c) => c.type === "constant" || c.type === "scope_resolution"),
    );
  },
  attribute(type, name) {
    const symbols = [...leaves(type.node)].filter((leaf) => leaf.type === "simple_symbol");
    const isDefined = symbols.some((leaf) => leaf.text === `:${name}`);
    return isDefined || type.file.symbols.has(`${type.symbol.name}.method_missing`) ? undefined : "none";
  },
  special(node) {
    // Constants found by their full path only.
    return node.type === "scope_resolution" && !childOf(node, "constant") ? undefined : "none";
  },
  supplied: rubySupplies,
  imports: () => ({ named: [], all: [] }),
  outside(name, file, resolver, at): Entity {
    if (/^\p{Lu}/u.test(name)) return orUnknown(resolver, constant(spacesAround(at), name));
    return orUnknown(resolver, method(file.path, name));
  },
  moduleMember: () => undefined,
};
