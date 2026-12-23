import type { Entity, Rules } from "../resolver.ts";
import { child, childOf, closest, leaves, type Node } from "../syntax.ts";
import { directoryOf, joinPath } from "../tree.ts";
import { orUnknown } from "./declared.ts";
import { words } from "./words.ts";

const afterEquals = (node: Node) => {
  const at = node.children.findIndex((c) => c.type === "=");
  return at < 0 ? undefined : node.children[at + 1];
};

export const zig: Rules = {
  uses: words(`call_expression field_expression.object binary_expression unary_expression return_expression
    parenthesized_expression pointer_type nullable_type error_union_type slice_type array_type parameter.type
    container_field.type variable_declaration.type function_declaration.type struct_initializer initializer_list
    arguments index_expression try_expression catch_expression null_coercion_expression dereference_expression
    if_statement.condition while_statement.condition for_statement switch_expression assignment_expression
    if_expression block_expression expression_statement comptime_expression range_expression switch_case
    for_expression while_expression`),
  labels: words(
    "field_initializer.name break_label block_label error_type error_set_declaration enum_declaration",
  ),
  position(leaf) {
    const { parent } = leaf;
    if (parent?.type !== "variable_declaration" || leaf.field === "type") return undefined;
    return afterEquals(parent) === leaf ? "use" : undefined;
  },
  blocks:
    /^(block|function_declaration|switch_case|for_statement|while_statement|if_statement|test_declaration|catch_expression)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (parent?.type === "variable_declaration") {
      const names = parent.children.filter(
        (c) => c.type === "identifier" && c !== afterEquals(parent) && c.field !== "type",
      );
      return names.length === 1 ? { type: child(parent, "type"), value: afterEquals(parent) } : {};
    }
    if (parent?.type === "parameter" && field === "name") return { type: child(parent, "type") };
    if (parent?.type === "payload") return {};
    return parent?.type === "function_declaration" && field === "name" ? {} : undefined;
  },
  member(node) {
    const [object, name] = [child(node, "object"), child(node, "member")];
    return node.type === "field_expression" && object && name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "call_expression" ? child(node, "function") : undefined),
  made: (node) => (node.type === "struct_initializer" ? node.children[0] : undefined),
  inner(node) {
    if (node.type === "error_union_type") return child(node, "ok");
    if (/^(pointer_type|nullable_type|try_expression)$/.test(node.type)) return node.children.at(-1);
    if (/^(catch|null_coercion|dereference)_expression$/.test(node.type)) return node.children[0];
    return node.type === "parenthesized_expression" ? node.children[1] : undefined;
  },
  typeOf: (node) => child(node, "type"),
  initial: (node) => (node.type === "variable_declaration" ? afterEquals(node) : undefined),
  aliases: true,
  hides: true,
  special(node, file, resolver): Entity | "none" {
    if (node.type !== "builtin_function") return "none";
    const name = childOf(node, "builtin_identifier")?.text;
    if (name === "@This") {
      const inner = closest(node, (at) => /^(struct|enum|union|opaque)_declaration$/.test(at.type));
      const [own] = resolver.enclosing(node, file);
      if (inner) return own && { kind: "symbol", decl: own };
      return { kind: "module", id: file.path };
    }
    const path = [...leaves(node)].find((leaf) => leaf.type === "string_content")?.text;
    if (name !== "@import" || !path?.endsWith(".zig")) return undefined;
    const id = joinPath(directoryOf(file.path), path);
    if (id === undefined) return undefined;
    return orUnknown(resolver, ({ tree }) => (tree.has(id) ? { kind: "module", id } : "missing"));
  },
  imports: (file) => ({
    named: [],
    all: file.written.has("usingnamespace") ? [{ find: () => undefined }] : [],
  }),
  moduleMember(id, name, resolver) {
    const file = resolver.tree.file(id);
    return file && resolver.inFile(name, file);
  },
};
