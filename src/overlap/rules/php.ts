import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, closest, compact, type Node, text } from "../syntax.ts";
import type { SourceFile } from "../tree.ts";
import { definitions, only, orUnknown } from "./declared.ts";
import { words } from "./words.ts";

const spaceOf = (file: SourceFile) => {
  const written = file.root.children.filter((c) => c.type === "namespace_definition");
  return written.length === 1 ? compact(child(written[0], "name")) : written.length === 0 ? "" : "?";
};

const inSpace = (space: string, name: string) => (resolver: Resolver) =>
  only(definitions(resolver, /\.php$/, name, spaceOf).filter((found) => found.space === space));

const split = (path: string): [string, string] => {
  const at = path.lastIndexOf("\\");
  return [path.slice(0, Math.max(0, at)), path.slice(at + 1)];
};

/** The variable's name in `$name`. */
const variable = (node: Node | undefined) =>
  node?.type === "variable_name" ? childOf(node, "name") : undefined;

export const php: Rules = {
  uses: words(`function_call_expression.function argument member_call_expression.object
    member_access_expression.object scoped_call_expression.scope class_constant_access_expression
    object_creation_expression named_type base_clause class_interface_clause use_declaration binary_expression
    qualified_name.prefix variable_name instanceof_expression`),
  labels: words(
    "member_call_expression.name member_access_expression.name argument.name const_element enum_case",
  ),
  position(leaf) {
    const { parent } = leaf;
    if (parent?.type !== "variable_name") return undefined;
    const around = parent.parent;
    if (around?.type === "assignment_expression" && parent.field === "left") return undefined;
    if (around?.type === "anonymous_function_use_clause") return childOf(around, "&") ? "unknown" : "use";
    const introduces =
      /(_parameter|_literal|foreach_statement|pair|catch_clause|_declaration|reference_assignment_expression|by_ref)$/;
    return introduces.test(around?.type ?? "") ? undefined : "use";
  },
  importing: /^namespace_(use_declaration|definition)$/,
  blocks: /^(function_definition|method_declaration)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    if (parent?.type !== "variable_name") return field === "name" ? {} : undefined;
    const around = parent.parent;
    if (around?.type === "assignment_expression") return { value: child(around, "right") };
    if (/^(simple|property_promotion)_parameter$/.test(around?.type ?? ""))
      return { type: child(around, "type") };
    return around && /^(global_declaration|reference_assignment_expression)$/.test(around.type)
      ? undefined
      : {};
  },
  member(node) {
    const [first, last] = [node.children[0], node.children.at(-1)];
    if (
      /^(nullsafe_)?member_(call|access)_expression$/.test(node.type) ||
      node.type === "scoped_call_expression"
    ) {
      const [object, name] = [child(node, "object", "scope"), child(node, "name")];
      return object && name ? { object, name } : undefined;
    }
    return node.type === "class_constant_access_expression" && first && last
      ? { object: first, name: last }
      : undefined;
  },
  called(node) {
    if (node.type === "function_call_expression") return child(node, "function");
    return /^((nullsafe_)?member|scoped)_call_expression$/.test(node.type) ? node : undefined;
  },
  made: (node) =>
    node.type === "object_creation_expression" ? childOf(node, "name", "qualified_name") : undefined,
  inner(node) {
    if (node.type === "parenthesized_expression") return node.children[1];
    if (node.type === "optional_type") return node.children[1];
    return node.type === "named_type" ? node.children[0] : undefined;
  },
  typeOf(node) {
    if (node.type === "property_element") return child(node.parent, "type");
    return child(node, "return_type");
  },
  special(node, file, resolver): Entity | "none" {
    if (node.type === "variable_name") {
      const name = variable(node);
      if (name?.text === "this") {
        const [own] = resolver.enclosing(node, file);
        return own && { kind: "value", decl: own };
      }
      const local = name && resolver.local(name, file);
      return local === "none" ? undefined : local;
    }
    if (node.type === "relative_scope" || /^(self|static|parent)$/.test(node.text)) {
      const [own] = resolver.enclosing(node, file);
      return own && text(node) !== "parent" ? { kind: "symbol", decl: own } : undefined;
    }
    if (node.type !== "qualified_name") return "none";
    const path = compact(node);
    if (!path.startsWith("\\")) return undefined;
    const [space, name] = split(path.slice(1));
    return orUnknown(resolver, inSpace(space, name));
  },
  hides: true,
  parents: /^(base_clause|class_interface_clause)\./,
  parentsOf(type) {
    const traits = (child(type, "body")?.children ?? []).filter((c) => c.type === "use_declaration");
    return [childOf(type, "base_clause"), ...traits].flatMap((list) =>
      (list?.children ?? []).filter((c) => c.type === "name" || c.type === "qualified_name"),
    );
  },
  attribute(type, name, resolver) {
    const { file, symbol, node } = type;
    if (file.symbols.has(`${symbol.name}.__call`)) return undefined;
    const property = resolver.declared(file, `${symbol.name}.$${name}`);
    const promoted = (file.written.get(name) ?? []).flatMap((leaf) => {
      const parameter = leaf.parent?.parent;
      const owner = closest(leaf, (at) => at.type === "class_declaration");
      return parameter?.type === "property_promotion_parameter" && owner === node ? [parameter] : [];
    });
    const written = property ? child(property.node.parent, "type") : child(promoted[0], "type");
    if (!property && promoted.length === 0) return "none";
    return written && resolver.typed(written, file);
  },
  imports(file, resolver) {
    const named: Import[] = [];
    const visit = (node: Node, prefix: string) => {
      if (node.type === "namespace_use_clause") {
        const path = childOf(node, "qualified_name", "name");
        const full = [prefix, compact(path)].filter(Boolean).join("\\");
        const [space, name] = split(full.replace(/^\\/, ""));
        const leaf = path?.type === "name" ? path : path?.children.at(-1);
        const alias = child(node, "alias")?.text ?? name;
        named.push({ name: alias, leaf, target: () => orUnknown(resolver, inSpace(space, name)) });
        return;
      }
      const inner =
        node.type === "namespace_use_declaration" ? compact(childOf(node, "namespace_name")) : prefix;
      if (/^(program|namespace_use_(declaration|group))$/.test(node.type))
        for (const item of node.children) visit(item, inner);
    };
    visit(file.root, "");
    return { named, all: [] };
  },
  outside(name, file, resolver) {
    const own = orUnknown(resolver, inSpace(spaceOf(file), name));
    if (own !== undefined || !spaceOf(file)) return own;
    // Only functions and constants are also looked for outside every namespace.
    const global = orUnknown(resolver, inSpace("", name));
    return typeof global === "object" && global.kind === "symbol" && global.decl.symbol.role === "type"
      ? undefined
      : global;
  },
  moduleMember: () => undefined,
};
