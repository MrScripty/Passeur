import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, compact, type Node } from "../syntax.ts";
import type { SourceFile } from "../tree.ts";
import { definitions, only, orUnknown } from "./declared.ts";
import { csharpSupplies } from "./supplied.ts";
import { words } from "./words.ts";

const fileSpace = (file: SourceFile) =>
  compact(child(childOf(file.root, "file_scoped_namespace_declaration"), "name"));

const inSpace = (space: string, name: string) => (resolver: Resolver) =>
  only(definitions(resolver, /\.cs$/, name, fileSpace).filter((found) => found.space === space));

const scopeOf = (node: Node): string => {
  const names: string[] = [];
  for (let at = node.parent; at; at = at.parent)
    if (at.type === "namespace_declaration") names.unshift(compact(child(at, "name")));
  return names.join(".");
};

const usings = (file: SourceFile) => {
  const found: { path: Node; alias: Node | undefined; isStatic: boolean }[] = [];
  const visit = (node: Node) => {
    if (node.type === "using_directive") {
      const alias = child(node, "name");
      const path = node.children.findLast((c) => /^(qualified_name|identifier)$/.test(c.type) && c !== alias);
      if (path) found.push({ path, alias, isStatic: childOf(node, "static") !== undefined });
    } else if (/^(compilation_unit|namespace_declaration|declaration_list)$/.test(node.type))
      node.children.forEach(visit);
  };
  visit(file.root);
  return found;
};

const declaredType = (node: Node | undefined) => {
  const type = child(node, "type");
  return type?.type === "implicit_type" ? undefined : type;
};

const split = (path: string): [string, string] => {
  const at = path.lastIndexOf(".");
  return [path.slice(0, Math.max(0, at)), path.slice(at + 1)];
};

export const csharp: Rules = {
  uses: words(`invocation_expression.function argument member_access_expression.expression assignment_expression
    binary_expression prefix_unary_expression postfix_unary_expression conditional_expression
    parenthesized_expression return_statement expression_statement variable_declarator element_access_expression
    initializer_expression cast_expression.type cast_expression.value is_expression.left is_expression.right
    as_expression.left as_expression.right is_pattern_expression.expression foreach_statement.type
    foreach_statement.right throw_statement throw_expression lambda_expression.body await_expression
    object_creation_expression.type variable_declaration.type parameter.type method_declaration.returns
    property_declaration.type type_argument_list array_type.type nullable_type.type base_list qualified_name.qualifier
    catch_declaration.type interpolation arrow_expression_clause equals_value_clause declaration_pattern.type
    constant_pattern typeof_expression using_statement lock_statement if_statement.condition while_statement
    switch_expression switch_statement.value yield_statement conditional_access_expression.condition
    array_creation_expression attribute.name type_parameter_constraint.type`),
  labels: words("attribute_argument name_colon"),
  position(leaf) {
    const { parent, field } = leaf;
    if (parent?.type === "argument" && field === "name") return "label";
    if (parent?.type === "variable_declarator" && field === "name") return undefined;
    if (parent?.type === "assignment_expression" && parent.parent?.type === "initializer_expression")
      return field === "left" ? "label" : "use";
    return undefined;
  },
  importing: /^using_directive$/,
  blocks:
    /^(block|method_declaration|constructor_declaration|local_function_statement|lambda_expression|foreach_statement|for_statement|catch_clause|using_statement|switch_section|switch_expression_arm)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (leaf.type === "implicit_parameter") return {};
    if (parent?.type === "foreach_statement" && field === "left") return { type: declaredType(parent) };
    if (field !== "name") return undefined;
    switch (parent?.type) {
      case "variable_declarator": {
        const equals = parent.children.findIndex((c) => c.text === "=");
        const value = equals < 0 ? undefined : parent.children[equals + 1];
        return { type: declaredType(parent.parent), value };
      }
      case "parameter":
      case "declaration_pattern":
        return { type: declaredType(parent) };
    }
    return /_(declaration|expression|statement|pattern|designation)$/.test(parent?.type ?? "")
      ? {}
      : undefined;
  },
  member(node) {
    const name = child(node, "name");
    if (!name || !/^(member_access_expression|qualified_name)$/.test(node.type)) return undefined;
    const object = child(node, "expression", "qualifier") ?? node.children[0];
    return object && object !== name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "invocation_expression" ? child(node, "function") : undefined),
  made: (node) => (node.type === "object_creation_expression" ? child(node, "type") : undefined),
  inner(node) {
    if (node.type === "parenthesized_expression") return node.children[1];
    if (node.type === "nullable_type") return child(node, "type");
    return node.type === "generic_name" ? node.children[0] : undefined;
  },
  typeOf(node) {
    if (node.type === "variable_declarator") return declaredType(node.parent);
    return child(node, node.type === "method_declaration" ? "returns" : "type");
  },
  special(node, file, resolver) {
    const type = node.type === "cast_expression" ? child(node, "type") : undefined;
    return type ? resolver.typed(type, file) : "none";
  },
  self: words("this"),
  implicit: true,
  parents: /^base_list\./,
  // What an interface declares is not reached through a class that implements it.
  parentsOf: (type) =>
    (childOf(type, "base_list")?.children ?? []).filter(
      (c) =>
        !/^[:,]$/.test(c.type) &&
        !(type.type !== "interface_declaration" && /^I\p{Lu}/u.test(compact(c).split(".").at(-1) ?? "")),
    ),
  scopeOf,
  supplied: csharpSupplies,
  imports(file, resolver) {
    const named = usings(file).flatMap(({ path, alias }): Import[] => {
      if (!alias) return [];
      const [space, name] = split(compact(path));
      return [
        {
          name: alias.text,
          leaf: child(path, "name"),
          target: () => orUnknown(resolver, inSpace(space, name)),
        },
      ];
    });
    return { named, all: [] };
  },
  outside(name, file, resolver, at) {
    let space = [fileSpace(file), at ? scopeOf(at) : ""].filter(Boolean).join(".");
    for (;;) {
      const found = orUnknown(resolver, inSpace(space, name));
      if (found !== undefined) return found;
      if (!space) break;
      [space] = split(space);
    }
    let found: Entity;
    for (const { path, alias, isStatic } of usings(file)) {
      if (alias) continue;
      if (isStatic) return undefined;
      const entity = orUnknown(resolver, inSpace(compact(path), name));
      if (entity === undefined) continue;
      if (found) return undefined;
      found = entity;
    }
    return found;
  },
  moduleMember: () => undefined,
};
