import type { Decl, Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, compact, type Node } from "../syntax.ts";
import { baseName, directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { words } from "./words.ts";

const packageName = (file: SourceFile) =>
  childOf(childOf(file.root, "package_clause"), "package_identifier")?.text;

/** The files of a package, as a file in it sees them, or as an importer does. */
function filesOf(resolver: Resolver, directory: string, user?: SourceFile): SourceFile[] {
  const paths = resolver.tree.remember("go directories", () => {
    const found = new Map<string, string[]>();
    for (const path of resolver.tree.paths())
      if (path.endsWith(".go")) found.set(directoryOf(path), [...(found.get(directoryOf(path)) ?? []), path]);
    return found;
  });
  const isTest = (path: string) => path.endsWith("_test.go");
  return (paths.get(directory) ?? []).flatMap((path) => {
    if (isTest(path) && !(user && isTest(user.path))) return [];
    const file = resolver.tree.file(path);
    return file && (!user || packageName(file) === packageName(user)) ? [file] : [];
  });
}

function inPackage(resolver: Resolver, files: SourceFile[], name: string): Entity {
  const found = files.filter((file) => file.symbols.has(name));
  const [only, ...others] = found;
  if (!only) return "missing";
  const decl = others.length === 0 ? resolver.declared(only, name) : undefined;
  return decl && { kind: "symbol", decl };
}

function directoryFor(tree: Tree, path: string): string | undefined {
  let best: { module: string; directory: string } | undefined;
  for (const file of tree.paths()) {
    if (baseName(file) !== "go.mod") continue;
    const module = /^module\s+(\S+)/m.exec(tree.text(file) ?? "")?.[1];
    if (!module || !(path === module || path.startsWith(`${module}/`))) continue;
    if (!best || module.length > best.module.length) best = { module, directory: directoryOf(file) };
  }
  if (!best) return undefined;
  const directory = joinPath(best.directory, path.slice(best.module.length)) ?? "";
  return [...tree.paths()].some((file) => file.endsWith(".go") && directoryOf(file) === directory)
    ? directory
    : undefined;
}

const typeNodes = (list: Node | undefined): (Node | undefined)[] =>
  (list?.children ?? []).flatMap((c) => {
    if (c.type !== "parameter_declaration") return [];
    const names = c.children.filter((inner) => inner.field === "name");
    return (names.length > 0 ? names : [c]).map(() => child(c, "type"));
  });

const embedded = (type: Node): Node[] => {
  const shape = child(type, "type");
  const list = shape?.type === "struct_type" ? childOf(shape, "field_declaration_list") : shape;
  return (list?.children ?? []).flatMap((member) => {
    if (member.type === "type_elem") return member.children.slice(0, 1);
    const inner = member.type === "field_declaration" && !child(member, "name") && child(member, "type");
    return inner ? [inner] : [];
  });
};

export const go: Rules = {
  typeWord: "type_identifier",
  uses: words(`call_expression.function argument_list selector_expression.operand binary_expression
    unary_expression parenthesized_expression index_expression slice_expression return_statement assignment_statement
    inc_statement dec_statement expression_statement composite_literal.type literal_element pointer_type slice_type
    array_type map_type channel_type generic_type type_arguments type_elem parameter_declaration.type
    variadic_parameter_declaration.type field_declaration.type var_spec.type const_spec.type type_spec.type
    type_alias.type function_declaration.result method_declaration.result method_elem.result func_literal.result
    function_type.result qualified_type.package type_conversion_expression type_assertion_expression
    if_statement.condition for_statement.condition range_clause.right type_case.type expression_case.value
    expression_switch_statement.value type_switch_statement.value variadic_argument send_statement go_statement
    defer_statement`),
  labels: words("keyed_element.key label_name package_clause import_spec"),
  position(leaf) {
    const { parent } = leaf;
    if (parent?.type === "literal_element" && parent.field === "key") return "label";
    if (parent?.type !== "expression_list") return undefined;
    const around = parent.parent?.type ?? "";
    if (around === "assignment_statement" || /^(return_statement|expression_case)$/.test(around))
      return "use";
    return parent.field === "right" || parent.field === "value" ? "use" : undefined;
  },
  importing: /^import_declaration$/,
  blocks:
    /^(block|function_declaration|method_declaration|func_literal|if_statement|for_statement|.*_case|.*switch_statement)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    const around = parent?.parent;
    if (parent?.type === "expression_list" && parent.field === "left" && around) {
      if (around.type !== "short_var_declaration") return {};
      const names = parent.children.filter((c) => c.type !== ",");
      const values = (child(around, "right")?.children ?? []).filter((c) => c.type !== ",");
      const at = names.indexOf(leaf);
      if (names.length === values.length) return { value: values[at] };
      return values.length === 1 ? { value: values[0], result: at } : {};
    }
    if (field === "alias" || parent?.field === "alias") return {};
    if (field !== "name") return undefined;
    switch (parent?.type) {
      case "parameter_declaration":
        return { type: child(parent, "type") };
      case "var_spec": {
        const values = (child(parent, "value")?.children ?? []).filter((c) => c.type !== ",");
        const single = values.length === 1 && parent.children.filter((c) => c.field === "name").length === 1;
        return { type: child(parent, "type"), value: single ? values[0] : undefined };
      }
      case "variadic_parameter_declaration":
      case "const_spec":
      case "type_spec":
      case "type_alias":
        return {};
    }
    return undefined;
  },
  member(node) {
    const object = child(node, "operand", "package");
    const name = child(node, "field", "name");
    return /^(selector_expression|qualified_type)$/.test(node.type) && object && name
      ? { object, name }
      : undefined;
  },
  called: (node) => (node.type === "call_expression" ? child(node, "function") : undefined),
  made: (node) => (node.type === "composite_literal" ? child(node, "type") : undefined),
  callsMake: true,
  inner(node) {
    if (node.type === "parenthesized_expression") return node.children[1];
    if (node.type === "unary_expression") return child(node, "operand");
    if (node.type === "pointer_type") return node.children[1];
    return node.type === "generic_type" ? child(node, "type") : undefined;
  },
  typeOf(node, result) {
    if (node.type === "var_spec" || node.type === "field_declaration") return child(node, "type");
    const returned = child(node, "result");
    if (returned?.type !== "parameter_list") return result ? undefined : returned;
    const types = typeNodes(returned);
    return result === undefined && types.length !== 1 ? undefined : types[result ?? 0];
  },
  initial(node) {
    const values = child(node, "value")?.children ?? [];
    return node.type === "var_spec" && values.length === 1 ? values[0] : undefined;
  },
  aliased: (node) => {
    const type = child(node, "type");
    return node.type === "type_alias" ? type : undefined;
  },
  hides: true,
  parentsOf: embedded,
  members(type, name, resolver) {
    const path = `${type.symbol.name}.${name}`;
    const files = filesOf(resolver, directoryOf(type.file.path), type.file);
    const found: Decl[] = [];
    for (const file of files) {
      if (file.path === type.file.path || !file.symbols.has(path)) continue;
      const decl = resolver.declared(file, path);
      if (!decl) return undefined;
      found.push(decl);
    }
    return found;
  },
  imports(file, resolver) {
    const named: Import[] = [];
    const all: { find: (name: string) => Entity }[] = [];
    const visit = (node: Node) => {
      if (node.type !== "import_spec") {
        for (const inner of node.children) visit(inner);
        return;
      }
      const path = compact(child(node, "path")).slice(1, -1);
      const alias = child(node, "name");
      const directory = directoryFor(resolver.tree, path);
      const removed =
        directory === undefined && resolver.past && directoryFor(resolver.past.tree, path) !== undefined;
      const target = (): Entity => {
        if (directory === undefined) return removed ? "missing" : undefined;
        return { kind: "module", id: directory };
      };
      if (alias?.type === "dot") all.push({ find: () => undefined });
      else {
        const [first] = directory === undefined ? [] : filesOf(resolver, directory);
        const name = alias?.text ?? (first && packageName(first)) ?? baseName(path);
        named.push({ name, target });
      }
    };
    for (const node of file.root.children) if (node.type === "import_declaration") visit(node);
    return { named, all };
  },
  outside: (name, file, resolver) =>
    inPackage(resolver, filesOf(resolver, directoryOf(file.path), file), name),
  moduleMember: (id, name, resolver) => inPackage(resolver, filesOf(resolver, id), name),
};
