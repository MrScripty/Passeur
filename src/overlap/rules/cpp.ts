import type { Decl, Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, compact, type Node } from "../syntax.ts";
import { directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { orUnknown } from "./declared.ts";
import { words } from "./words.ts";

/** Names the standard library also declares, which overload resolution or `using namespace` may choose instead. */
const STANDARD =
  words(`abs accumulate advance all_of any_of apply at back back_inserter begin bind c_str cbegin cend
ceil clamp clear close connect copy count data distance div emplace emplace_back empty end equal erase exchange exit
exp fill find find_if first floor for_each format forward free front function get get_if getline hash hold_alternative
insert invoke iota isalpha isdigit isspace iter_swap join less list listen log make_pair make_shared make_tuple
make_unique malloc map max memcpy memset min move mutex next none_of open optional pair partition pop pow prev print
printf push push_back queue read ref release remove rename replace reset resize reverse rotate round search second
select send set shuffle signal size sleep sort span sqrt stack string strlen swap system thread tie time to_string
transform tuple unique use_count value vector visit wait write`);

const SOURCES = /\.(c|h|cc|cpp|cxx|hh|hpp|hxx)$/i;

/** The files a file includes, directly or not. Undefined if one of its own includes is not here. */
function included(tree: Tree, path: string): readonly string[] | undefined {
  return tree.remember(`includes ${path}`, () => {
    const found = new Set<string>([path]);
    for (const at of found) {
      for (const [, wanted = ""] of (tree.text(at) ?? "").matchAll(
        /^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"/gm,
      )) {
        const beside = joinPath(directoryOf(at), wanted);
        if (beside !== undefined && tree.has(beside)) {
          found.add(beside);
          continue;
        }
        const others = [...tree.paths()].filter((other) => other === wanted || other.endsWith(`/${wanted}`));
        const [only, second] = others;
        if (!only || second) return undefined;
        found.add(only);
      }
    }
    return [...found].filter((file) => SOURCES.test(file));
  });
}

const spaceOf = (node: Node | undefined): string => {
  const names: string[] = [];
  for (let at = node?.parent; at; at = at.parent)
    if (at.type === "namespace_definition") names.unshift(...compact(child(at, "name")).split("::"));
  return names.filter(Boolean).join(".");
};

const outward = (space: string): string[] => {
  const parts = space ? space.split(".") : [];
  return Array.from({ length: parts.length + 1 }, (_, i) => parts.slice(0, parts.length - i).join("."));
};

/** What the files a file includes declare under a full name. */
const declaredAs =
  (from: string, name: string) =>
  (resolver: Resolver): Entity => {
    const files = included(resolver.tree, from);
    if (!files) return undefined;
    const found: Decl[] = [];
    let isSpace = false;
    for (const path of files) {
      const file = resolver.tree.file(path);
      if (!file) return undefined;
      if (file.symbols.has(name)) {
        const decl = resolver.declared(file, name);
        if (!decl) return undefined;
        found.push(decl);
      } else isSpace ||= spaces(file).has(name);
    }
    const [only, second] = found;
    if (second || (only && isSpace)) return undefined;
    if (only) return { kind: "symbol", decl: only };
    return isSpace ? { kind: "module", id: `${from}\0${name}` } : "missing";
  };

const spaces = (file: SourceFile) => {
  const found = new Set<string>();
  const visit = (node: Node, outer: string) => {
    let inner = outer;
    if (node.type === "namespace_definition")
      for (const name of compact(child(node, "name")).split("::").filter(Boolean)) {
        inner = inner ? `${inner}.${name}` : name;
        found.add(inner);
      }
    if (
      /^(translation_unit|namespace_definition|declaration_list|preproc_\w+|linkage_specification)$/.test(
        node.type,
      )
    )
      for (const item of node.children) visit(item, inner);
  };
  visit(file.root, "");
  return found;
};

/** The declaration a declarator belongs to, and the initial value on the way. */
function declarationOf(
  leaf: Node,
): { outer: Node; value: Node | undefined; isFunction: boolean } | undefined {
  let [at, value, isFunction]: [Node | undefined, Node | undefined, boolean] = [leaf, undefined, false];
  while (at?.parent && (at.field === "declarator" || /_declarator$/.test(at.parent.type))) {
    at = at.parent;
    if (at.type === "init_declarator") value = child(at, "value");
    if (/^(function|structured_binding)_declarator$/.test(at.type)) isFunction = true;
    if (!/_declarator$/.test(at.type)) return { outer: at, value, isFunction };
  }
  return undefined;
}

export const cpp: Rules = {
  uses: words(`call_expression.function argument_list field_expression.argument binary_expression unary_expression
    pointer_expression update_expression assignment_expression conditional_expression parenthesized_expression
    return_statement expression_statement init_declarator.value initializer_list subscript_expression
    subscript_argument_list cast_expression sizeof_expression new_expression.type type_descriptor.type declaration.type
    parameter_declaration.type optional_parameter_declaration.type optional_parameter_declaration.default_value
    field_declaration.type function_definition.type template_type.name template_function.name base_class_clause
    for_range_loop.right for_range_loop.type condition_clause throw_statement case_statement.value
    qualified_identifier.scope lambda_capture_specifier compound_literal_expression.type comma_expression
    delete_expression do_statement switch_statement array_declarator.size co_await_expression co_return_statement`),
  labels: words(`field_designator field_initializer.field labeled_statement goto_statement
    namespace_definition.name nested_namespace_specifier`),
  importing: /^(preproc_include|using_declaration|namespace_alias_definition)$/,
  blocks:
    /^(compound_statement|function_definition|lambda_expression|for_range_loop|for_statement|catch_clause|if_statement|while_statement)$/,
  binds(leaf) {
    const found = declarationOf(leaf);
    if (!found) return leaf.field === "name" && /_specifier$/.test(leaf.parent?.type ?? "") ? {} : undefined;
    const type = child(found.outer, "type");
    if (found.isFunction) return {};
    return type?.type === "placeholder_type_specifier" ? { value: found.value } : { type };
  },
  member(node) {
    const [object, name] = [child(node, "argument", "scope"), child(node, "field", "name")];
    return /^(field_expression|qualified_identifier)$/.test(node.type) &&
      object &&
      name &&
      name.children.length === 0
      ? { object, name }
      : undefined;
  },
  called: (node) => (node.type === "call_expression" ? child(node, "function") : undefined),
  made: (node) => (/^(new|compound_literal)_expression$/.test(node.type) ? child(node, "type") : undefined),
  callsMake: true,
  inner(node) {
    switch (node.type) {
      case "parenthesized_expression":
        return node.children[1];
      case "pointer_expression":
        return child(node, "argument");
      case "type_descriptor":
        return child(node, "type");
      case "qualified_identifier": {
        // `a::b::c` is written as `a::(b::c)`.
        const name = child(node, "name");
        return name && name.children.length > 0 ? name : undefined;
      }
      case "template_type": {
        const name = child(node, "name");
        if (!/^(unique_ptr|shared_ptr)$/.test(name?.text ?? "")) return name;
        return childOf(child(node, "arguments"), "type_descriptor");
      }
    }
    return node.type === "template_function" ? child(node, "name") : undefined;
  },
  typeOf: (node) => child(node, "type"),
  special(node, file, resolver) {
    const { parent, field } = node;
    if (parent?.type !== "qualified_identifier" || field !== "scope") return "none";
    const outer = parent.parent;
    if (outer?.type === "qualified_identifier" && parent.field === "name") {
      const before = child(outer, "scope");
      const entity = before && resolver.evaluate(before, file);
      return resolver.memberOf(entity, node.text);
    }
    // A namespace is not a name of its own to the rest of the resolver.
    const local = node.children.length === 0 ? resolver.local(node, file) : undefined;
    return local === "none" ? resolver.inFile(node.text, file, spaceOf(node), node) : local;
  },
  self: words("this"),
  implicit: true,
  hides: true,
  ownerOf(node) {
    if (node.type !== "function_definition") return undefined;
    let at = child(node, "declarator");
    while (at && at.type !== "qualified_identifier") at = child(at, "declarator");
    let owner = child(at, "scope");
    for (let inner = child(at, "name"); inner?.type === "qualified_identifier"; inner = child(inner, "name"))
      owner = child(inner, "scope");
    return owner;
  },
  parents: /^base_class_clause\./,
  parentsOf: (type) =>
    (childOf(type, "base_class_clause")?.children ?? []).filter((c) =>
      /identifier$|^template_type$/.test(c.type),
    ),
  members: (_type, name) => (/^(get|reset|release|use_count|swap)$/.test(name) ? undefined : []),
  scopeOf: spaceOf,
  imports(file, resolver) {
    const named: Import[] = [];
    const visit = (node: Node) => {
      const path = node.type === "using_declaration" ? childOf(node, "qualified_identifier") : undefined;
      if (path) {
        const full = compact(path).split("::").filter(Boolean);
        const target = () => orUnknown(resolver, declaredAs(file.path, full.join(".")));
        named.push({ name: full.at(-1) ?? "", target });
      }
      for (const inner of node.children) if (inner.children.length > 0) visit(inner);
    };
    visit(file.root);
    return { named, all: [] };
  },
  outside(name, file, resolver, at) {
    if (STANDARD.has(name)) return undefined;
    const search = (space: string) => {
      const full = space ? `${space}.${name}` : name;
      return orUnknown(resolver, declaredAs(file.path, full));
    };
    for (const space of outward(spaceOf(at))) {
      const found = search(space);
      if (found !== undefined) return found;
    }
    // Everything a `using namespace` brings in, which must be the only match.
    const opened = (included(resolver.tree, file.path) ?? []).flatMap((path) => [
      ...(resolver.tree.text(path) ?? "").matchAll(/\busing\s+namespace\s+([\w:]+)\s*;/g),
    ]);
    const found = [...new Set(opened.map(([, space = ""]) => space.replaceAll("::", ".")))]
      .map(search)
      .filter((entity) => entity !== undefined);
    return found.length === 1 ? found[0] : undefined;
  },
  moduleMember(id, name, resolver) {
    const [from = "", space = ""] = id.split("\0");
    return orUnknown(resolver, declaredAs(from, `${space}.${name}`));
  },
};
