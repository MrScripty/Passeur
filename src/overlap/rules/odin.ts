import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, leaves, type Node } from "../syntax.ts";
import { baseName, directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { only, orUnknown } from "./declared.ts";
import { words } from "./words.ts";

const filesIn = (tree: Tree, directory: string) =>
  [...tree.paths()].filter((path) => path.endsWith(".odin") && directoryOf(path) === directory);

const inPackage = (directory: string, name: string) => (resolver: Resolver) =>
  only(
    filesIn(resolver.tree, directory).flatMap((path) => {
      const file = resolver.tree.file(path);
      return file?.symbols.has(name) ? [{ decl: resolver.declared(file, name) }] : [];
    }),
  );

/** A call after a dot is written inside the member access: `a.(b(c))`. */
const isMemberCall = (node: Node) =>
  node.type === "call_expression" &&
  node.parent?.type === "member_expression" &&
  node.parent.children[0] !== node;

const TYPED = /^(parameter|var_declaration|named_type)$/;

export const odin: Rules = {
  uses: words(`call_expression.function call_expression.argument member_expression binary_expression unary_expression
    return_statement type pointer_type struct update_statement if_statement.condition for_statement.condition
    switch_statement.condition switch_case.condition index_expression parenthesized_expression ternary_expression
    in_expression block when_statement.condition cast_expression expression field_type address range_expression
    or_return_expression or_else_expression slice_expression defer_statement array_type variadic_type map_type`),
  labels: words("struct_field package_declaration enum_declaration label_statement attribute"),
  position(leaf) {
    const { parent, field } = leaf;
    const at = parent?.children.indexOf(leaf) ?? 0;
    const before = parent?.children.slice(0, at).map((c) => c.type) ?? [];
    if (parent?.type === "call_expression" && field === "argument")
      return parent.children[at + 1]?.type === "=" ? "label" : "use";
    if (parent?.type === "assignment_statement") {
      const isDefinition = childOf(parent, ":=") !== undefined;
      return !isDefinition || before.includes(":=") ? "use" : undefined;
    }
    if (parent?.type === "for_statement" && !field) return before.includes("in") ? "use" : undefined;
    if (parent && TYPED.test(parent.type)) return before.includes("=") ? "use" : undefined;
    return undefined;
  },
  importing: /^import_declaration$/,
  blocks: /^(block|procedure|procedure_declaration|for_statement|if_statement|switch_statement|switch_case)$/,
  binds(leaf) {
    const { parent } = leaf;
    if (parent?.type === "assignment_statement") {
      const names = parent.children.slice(
        0,
        parent.children.findIndex((c) => c.type === ":="),
      );
      return names.length === 1 ? { value: parent.children.at(-1) } : {};
    }
    if (parent && TYPED.test(parent.type)) return { type: childOf(parent, "type") };
    return parent?.type === "for_statement" || parent?.type === "const_declaration" ? {} : undefined;
  },
  member(node) {
    if (isMemberCall(node)) {
      const name = child(node, "function");
      return name && { object: node.parent?.children[0], name };
    }
    const [object, name] = [node.children[0], node.children.at(-1)];
    return /^(member_expression|field_type)$/.test(node.type) &&
      object &&
      object !== name &&
      name?.type === "identifier"
      ? { object, name }
      : undefined;
  },
  called: (node) =>
    node.type !== "call_expression" ? undefined : isMemberCall(node) ? node : child(node, "function"),
  made: (node) => (node.type === "struct" ? node.children[0] : undefined),
  inner(node) {
    if (node.type === "type") return node.children.length === 1 ? node.children[0] : undefined;
    if (node.type === "pointer_type") return node.children.at(-1);
    if (node.type === "member_expression" && node.children.at(-1)?.type === "call_expression")
      return node.children.at(-1);
    return node.type === "parenthesized_expression" ? node.children[1] : undefined;
  },
  typeOf: (node) =>
    childOf(node.type === "procedure_declaration" ? childOf(node, "procedure") : node, "type"),
  hides: true,
  // Members of what a field is `using` are members too.
  members: (type) => ([...leaves(type.node)].some((leaf) => leaf.text === "using") ? undefined : []),
  imports(file: SourceFile, resolver) {
    const named = file.root.children.flatMap((node): Import[] => {
      if (node.type !== "import_declaration") return [];
      const path = [...leaves(node)].find((leaf) => leaf.type === "string_content")?.text ?? "";
      const name = child(node, "alias")?.text ?? baseName(path.replace(/^\w+:/, ""));
      const directory = path.includes(":") ? undefined : joinPath(directoryOf(file.path), path);
      const target = (): Entity =>
        directory === undefined
          ? undefined
          : orUnknown(resolver, ({ tree }) =>
              filesIn(tree, directory).length > 0 ? { kind: "module", id: directory } : "missing",
            );
      return [{ name, target }];
    });
    return { named, all: [] };
  },
  outside: (name, file, resolver) => orUnknown(resolver, inPackage(directoryOf(file.path), name)),
  moduleMember: (id, name, resolver) => orUnknown(resolver, inPackage(id, name)),
};
