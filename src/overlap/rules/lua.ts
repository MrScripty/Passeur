import type { Entity, Resolver, Rules } from "../resolver.ts";
import { child, childOf, leaves, type Node } from "../syntax.ts";
import { directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { orUnknown } from "./declared.ts";
import { words } from "./words.ts";

function moduleFile(tree: Tree, from: string, name: string): string | undefined {
  const path = name.replaceAll(".", "/");
  const found = new Set<string>();
  for (let at = directoryOf(from); ; at = directoryOf(at)) {
    for (const root of ["", "lua", "src", "lib"])
      for (const file of [`${path}.lua`, `${path}/init.lua`]) {
        const candidate = joinPath(at, root, file);
        if (candidate !== undefined && tree.has(candidate)) found.add(candidate);
      }
    if (!at) break;
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** What a file returns: the last statement's only value. */
function returned(file: SourceFile): Node | undefined {
  const last = file.root.children.at(-1);
  const values = last?.type === "return_statement" ? childOf(last, "expression_list")?.children : undefined;
  return values?.length === 1 ? values[0] : undefined;
}

function field(file: SourceFile, table: string, name: string, resolver: Resolver): Entity {
  const path = `${table}.${name}`;
  if (file.symbols.has(path)) {
    const decl = resolver.declared(file, path);
    return decl && { kind: "symbol", decl };
  }
  // It may be set in a way not understood here.
  const isOpen =
    file.written.has("setmetatable") || [...leaves(file.root)].some((leaf) => leaf.text === name);
  return isOpen ? undefined : "missing";
}

export const lua: Rules = {
  uses: words(`function_call.name arguments dot_index_expression.table method_index_expression.table
    bracket_index_expression expression_list binary_expression unary_expression parenthesized_expression field.value
    if_statement.condition elseif_statement.condition while_statement.condition repeat_statement.condition`),
  labels: words("field.name attribute goto_statement label_statement"),
  blocks: /^(block|function_declaration|function_definition|for_statement|chunk|do_statement)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (parent?.type === "variable_list") {
      const assignment = parent.parent;
      const values = childOf(assignment, "expression_list")?.children ?? [];
      const isOnly = parent.children.filter((c) => c.field === "name").length === 1 && values.length === 1;
      return isOnly && assignment?.parent?.type === "variable_declaration" ? { value: values[0] } : {};
    }
    return /^(parameters|for_numeric_clause)$/.test(parent?.type ?? "") ||
      (field === "name" && parent?.type === "function_declaration")
      ? {}
      : undefined;
  },
  member(node) {
    const [object, name] = [child(node, "table"), child(node, "field", "method")];
    return /^(dot|method)_index_expression$/.test(node.type) && object && name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "function_call" ? child(node, "name") : undefined),
  inner: (node) => (node.type === "parenthesized_expression" ? node.children[1] : undefined),
  typeOf: () => undefined,
  initial(node) {
    const values = childOf(node, "expression_list")?.children ?? [];
    return node.type === "assignment_statement" && values.length === 1 ? values[0] : undefined;
  },
  aliases: true,
  special(node, file, resolver) {
    if (node.type === "function_call" && child(node, "name")?.text === "require") {
      const written = [...leaves(child(node, "arguments") ?? node)].filter(
        (leaf) => leaf.type === "string_content",
      );
      const [name, second] = written;
      if (!name || second) return undefined;
      return orUnknown(resolver, ({ tree }) => {
        const id = moduleFile(tree, file.path, name.text);
        return id ? { kind: "module", id } : "missing";
      });
    }
    // A table filled in by the statements that follow it.
    const access = node.type === "dot_index_expression" ? lua.member(node) : undefined;
    const table = access?.object && resolver.evaluate(access.object, file);
    if (!access || typeof table !== "object" || table.kind !== "symbol" || table.decl.symbol.role !== "value")
      return "none";
    return field(table.decl.file, table.decl.symbol.name, access.name.text, resolver);
  },
  imports: () => ({ named: [], all: [] }),
  moduleMember(id, name, resolver) {
    const file = resolver.tree.file(id);
    const value = file && returned(file);
    if (!value) return undefined;
    if (value.type === "identifier")
      return file.symbols.get(value.text)?.parts.length === 1
        ? field(file, value.text, name, resolver)
        : undefined;
    if (value.type !== "table_constructor") return undefined;
    const fields = value.children.filter((c) => c.type === "field");
    const [found, second] = fields.filter(
      (c) => child(c, "name")?.text === name && childOf(c, "=") && !childOf(c, "["),
    );
    if (second) return undefined;
    const given = child(found, "value");
    if (given) return resolver.evaluate(given, file);
    return fields.every((c) => child(c, "name")?.type === "identifier") ? "missing" : undefined;
  },
};
