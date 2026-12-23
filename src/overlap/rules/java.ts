import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { isType } from "../resolver.ts";
import { child, childOf, compact, type Node } from "../syntax.ts";
import type { SourceFile } from "../tree.ts";
import { definitions, only, orUnknown } from "./declared.ts";
import { javaSupplies } from "./supplied.ts";
import { words } from "./words.ts";

const packageOf = (file: SourceFile) => {
  const written = childOf(file.root, "package_declaration");
  return written ? compact(childOf(written, "scoped_identifier", "identifier")) : "";
};

const typeIn = (space: string, name: string) => (resolver: Resolver) =>
  only(definitions(resolver, /\.java$/, name, packageOf).filter((found) => found.space === space));

const imports = (file: SourceFile) =>
  file.root.children.flatMap((node) => {
    const path = childOf(node, "scoped_identifier", "identifier");
    return node.type === "import_declaration" && path
      ? [{ path, isStatic: childOf(node, "static"), isAll: childOf(node, "asterisk") }]
      : [];
  });

const typesOf = (node: Node | undefined): Node[] =>
  (node?.children ?? []).flatMap((c) =>
    c.type === "type_list" ? typesOf(c) : /type/.test(c.type) ? [c] : [],
  );

const declaredType = (node: Node | undefined) => {
  const type = child(node, "type");
  return type?.text === "var" ? undefined : type;
};

export const java: Rules = {
  uses: words(`method_invocation.name method_invocation.object argument_list field_access.object assignment_expression binary_expression
    unary_expression update_expression ternary_expression parenthesized_expression return_statement
    expression_statement variable_declarator.value array_access array_initializer cast_expression
    instanceof_expression.left instanceof_expression.right enhanced_for_statement.value throw_statement
    lambda_expression.body method_reference object_creation_expression.type field_declaration.type
    local_variable_declaration.type formal_parameter.type method_declaration.type generic_type type_arguments
    array_type.element superclass type_list catch_type scoped_type_identifier type_bound throws
    synchronized_statement resource.type resource.value enhanced_for_statement.type spread_parameter
    record_pattern type_pattern class_literal annotation.name marker_annotation.name wildcard
    array_creation_expression assert_statement yield_statement explicit_constructor_invocation`),
  labels: words("element_value_pair.key labeled_statement break_statement continue_statement"),
  importing: /^(import|package)_declaration$/,
  blocks:
    /^(block|constructor_body|method_declaration|constructor_declaration|lambda_expression|catch_clause|(enhanced_)?for_statement|try_with_resources_statement|switch_block_statement_group|switch_rule)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (parent?.type === "lambda_expression") return field === "parameters" ? {} : undefined;
    if (parent?.type === "inferred_parameters") return {};
    if (parent?.type === "instanceof_expression" && field === "name") return { type: child(parent, "right") };
    if (field !== "name") return undefined;
    switch (parent?.type) {
      case "variable_declarator":
        return { type: declaredType(parent.parent), value: child(parent, "value") };
      case "formal_parameter":
      case "enhanced_for_statement":
      case "resource":
        return { type: declaredType(parent), value: child(parent, "value") };
    }
    return /_(parameter|declaration|pattern)$/.test(parent?.type ?? "") ? {} : undefined;
  },
  member(node) {
    const first = node.children[0];
    const last = node.children.at(-1);
    switch (node.type) {
      case "method_invocation": {
        const name = child(node, "name");
        return name && { object: child(node, "object"), name };
      }
      case "field_access": {
        const name = child(node, "field");
        return name && { object: child(node, "object"), name };
      }
      case "scoped_type_identifier":
      case "method_reference":
        return first && last && first !== last ? { object: first, name: last } : undefined;
    }
    return undefined;
  },
  called: (node) => (node.type === "method_invocation" ? node : undefined),
  made: (node) =>
    node.type === "object_creation_expression" && !childOf(node, "class_body")
      ? child(node, "type")
      : undefined,
  inner(node) {
    if (node.type === "parenthesized_expression") return node.children[1];
    return node.type === "generic_type" ? node.children[0] : undefined;
  },
  typeOf(node) {
    if (node.type === "variable_declarator") return declaredType(node.parent);
    return node.type === "method_declaration" ? child(node, "type") : undefined;
  },
  special(node, file, resolver) {
    const type = node.type === "cast_expression" ? child(node, "type") : undefined;
    return type ? resolver.typed(type, file) : "none";
  },
  self: words("this"),
  implicit: true,
  parents: /^(superclass|type_list|object_creation_expression)\./,
  parentsOf: (type) =>
    [child(type, "superclass"), child(type, "interfaces"), childOf(type, "extends_interfaces")].flatMap(
      typesOf,
    ),
  supplied: javaSupplies,
  imports(file, resolver) {
    const named = imports(file).flatMap(({ path, isStatic, isAll }): Import[] => {
      const [space, leaf] = [child(path, "scope"), child(path, "name")];
      if (isAll || !space || !leaf) return [];
      const target = (): Entity => {
        if (!isStatic) return orUnknown(resolver, typeIn(compact(space), leaf.text));
        const [outer, name] = [child(space, "scope"), child(space, "name")?.text ?? ""];
        const type = orUnknown(resolver, typeIn(compact(outer), name));
        return isType(type) ? resolver.memberOf(type, leaf.text) : type;
      };
      return [{ name: leaf.text, leaf, target }];
    });
    return { named, all: [] };
  },
  outside(name, file, resolver) {
    // A package's own types come before those of an import of everything.
    const own = orUnknown(resolver, typeIn(packageOf(file), name));
    if (own !== undefined && own !== "missing") return own;
    const spaces = imports(file).filter(({ isAll }) => isAll);
    if (spaces.length === 0) return own;
    const found = spaces.map(({ path, isStatic }) =>
      isStatic ? undefined : orUnknown(resolver, typeIn(compact(path), name)),
    );
    return found.length === 1 ? found[0] : undefined;
  },
  moduleMember: () => undefined,
};
