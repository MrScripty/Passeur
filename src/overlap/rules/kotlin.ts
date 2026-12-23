import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, closest, compact, type Node } from "../syntax.ts";
import type { SourceFile } from "../tree.ts";
import { definitions, only, orUnknown } from "./declared.ts";
import { kotlinSupplies } from "./supplied.ts";
import { words } from "./words.ts";

const packageOf = (file: SourceFile) =>
  compact(childOf(childOf(file.root, "package_header"), "qualified_identifier"));

const inPackage = (space: string, name: string) => (resolver: Resolver) =>
  only(definitions(resolver, /\.kts?$/, name, packageOf).filter((found) => found.space === space));

const TYPES = ["user_type", "nullable_type"] as const;

/** The type an extension function extends. */
function receiver(node: Node): Node | undefined {
  const type = childOf(node, ...TYPES);
  const name = child(node, "name");
  return type && name && node.children.indexOf(type) < node.children.indexOf(name) ? type : undefined;
}

const isExtension = (resolver: Resolver, name: string) =>
  resolver.tree.remember(`extension ${name}`, () => {
    const pattern = new RegExp(`\\b(fun|val|var)\\s+(<[^>]*>\\s*)?[\\w.<>?, ]+\\.${name}\\b`);
    return [...resolver.tree.paths()].some(
      (path) => /\.kts?$/.test(path) && pattern.test(resolver.tree.text(path) ?? ""),
    );
  });

export const kotlin: Rules = {
  uses: words(`call_expression navigation_expression value_arguments binary_expression unary_expression
    parenthesized_expression return_expression assignment index_expression property_declaration if_expression
    when_subject when_entry is_expression as_expression in_expression infix_expression range_expression
    throw_expression block function_body user_type constructor_invocation interpolation while_statement
    do_while_statement spread_expression annotated_lambda callable_reference explicit_delegation lambda_literal
    range_test`),
  labels: words("label package_header qualified_identifier use_site_target enum_entry"),
  position(leaf) {
    const { parent } = leaf;
    if (parent?.type === "value_argument")
      return parent.children[0] === leaf && parent.children[1]?.text === "=" ? "label" : "use";
    if (parent?.type === "for_statement") return "use"; // the variables are declarations inside it
    return undefined;
  },
  importing: /^(import|package_header)$/,
  blocks:
    /^(block|function_declaration|lambda_literal|for_statement|catch_block|anonymous_function|when_entry)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    switch (parent?.type) {
      case "variable_declaration": {
        const around = parent.parent;
        const value =
          around?.type === "property_declaration"
            ? around.children[around.children.findIndex((c) => c.type === "=") + 1]
            : undefined;
        return {
          type: childOf(parent, ...TYPES),
          value: value?.type === "val" || value?.type === "var" ? undefined : value,
        };
      }
      case "parameter":
      case "class_parameter":
        return parent.children.find((c) => c.type === "identifier") === leaf
          ? { type: childOf(parent, ...TYPES) }
          : undefined;
      case "catch_block":
        return {};
    }
    return field === "name" || field === "type" ? {} : undefined;
  },
  member(node) {
    const [object, name] = [node.children[0], node.children.at(-1)];
    return node.type === "navigation_expression" &&
      object &&
      name?.type === "identifier" &&
      childOf(node, ".", "?.")
      ? { object, name }
      : undefined;
  },
  called: (node) => (node.type === "call_expression" ? node.children[0] : undefined),
  callsMake: true,
  inner(node) {
    if (node.type === "parenthesized_expression") return node.children[1];
    if (node.type === "nullable_type") return node.children[0];
    if (node.type === "unary_expression") return childOf(node, "!!") ? child(node, "argument") : undefined;
    if (node.type !== "user_type") return undefined;
    return node.children.filter((c) => c.type === "identifier").length === 1 ? node.children[0] : undefined;
  },
  typeOf(node) {
    if (node.type === "property_declaration") return childOf(childOf(node, "variable_declaration"), ...TYPES);
    if (node.type !== "function_declaration") return childOf(node, ...TYPES);
    const parameters = node.children.findIndex((c) => c.type === "function_value_parameters");
    return node.children.slice(parameters).find((c) => (TYPES as readonly string[]).includes(c.type));
  },
  initial(node) {
    const equals = node.children.findIndex((c) => c.type === "=");
    return node.type === "property_declaration" && equals >= 0 ? node.children[equals + 1] : undefined;
  },
  aliased: (node) => (node.type === "type_alias" ? childOf(node, ...TYPES) : undefined),
  special(node, file, resolver) {
    if (node.type !== "this_expression") return "none";
    // A function given as an argument may have an object of its own.
    const around = closest(node, (at) =>
      /^(lambda_literal|function_declaration|anonymous_function)$/.test(at.type),
    );
    if (around && around.type !== "function_declaration") return undefined;
    const type = around && receiver(around);
    if (type) return resolver.typed(type, file);
    const [own] = resolver.enclosing(node, file);
    return own && { kind: "value", decl: own };
  },
  hasReceiver(leaf) {
    if (/^\p{Lu}/u.test(leaf.text)) return false;
    return closest(leaf, (at) => at.type === "lambda_literal" || receiver(at) !== undefined) !== undefined;
  },
  implicit: true,
  parents: /^(constructor_invocation|delegation_specifier)\./,
  parentsOf: (type) =>
    (childOf(type, "delegation_specifiers")?.children ?? []).flatMap((c) => {
      const written = c.children[0];
      return written
        ? [written.type === "constructor_invocation" ? (written.children[0] ?? written) : written]
        : [];
    }),
  members: (_type, name, resolver) => (isExtension(resolver, name) ? undefined : []),
  supplied: kotlinSupplies,
  imports(file, resolver) {
    const named: Import[] = [];
    const all: { find: (name: string) => Entity }[] = [];
    for (const node of file.root.children) {
      const path = node.type === "import" ? childOf(node, "qualified_identifier") : undefined;
      if (!path) continue;
      if (childOf(node, "*")) {
        const space = compact(path);
        all.push({ find: (name) => orUnknown(resolver, inPackage(space, name)) });
        continue;
      }
      const leaf = path.children.at(-1);
      const space = compact(path).split(".").slice(0, -1).join(".");
      if (!leaf) continue;
      const alias = childOf(node, "identifier");
      named.push({
        name: alias?.text ?? leaf.text,
        leaf,
        target: () => orUnknown(resolver, inPackage(space, leaf.text)),
      });
    }
    return { named, all };
  },
  outside: (name, file, resolver) => orUnknown(resolver, inPackage(packageOf(file), name)),
  moduleMember: () => undefined,
};
