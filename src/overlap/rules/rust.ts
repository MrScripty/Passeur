import type { Decl, Entity, Import, Resolver, Rules } from "../resolver.ts";
import { isType } from "../resolver.ts";
import { child, closest, compact, type Node } from "../syntax.ts";
import { baseName, directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { rustSupplies } from "./supplied.ts";
import { words } from "./words.ts";

/** Macros whose arguments are ordinary expressions, so that names in them define nothing. */
const PLAIN_MACROS =
  words(`anyhow assert assert_eq assert_ne bail bench black_box concat dbg debug debug_assert
debug_assert_eq debug_assert_ne ensure env eprint eprintln error format format_args html include_str info json
join line matches panic print println select span todo trace trace_span try_join unimplemented unreachable vec warn
write writeln info_span debug_span error_span warn_span include_bytes`);

/** Names the standard library's traits and pointers also use, so that a type may have them from there. */
const STANDARD_MEMBERS =
  words(`add all any as_bytes as_deref as_mut as_ref as_str borrow borrow_mut by_ref chain clone
clone_from clone_into cloned cmp collect copied count default deref deref_mut div downcast drop entry enumerate eq
expect extend filter find first flush fmt fold for_each from from_iter from_str ge get get_mut gt hash index index_mut
insert into into_inner into_iter is_empty is_err is_none is_ok is_some iter iter_mut join last le len lock lt map
map_err max min mul ne neg new_unchecked next not nth ok ok_or or or_else parse partial_cmp peek poll pop position push
read recv rem replace rev send skip sort source split sub sum swap take to_bytes to_owned to_string to_vec try_from
try_into try_lock unwrap unwrap_or unwrap_or_default unwrap_or_else upgrade with write zip`);

const PRELUDE =
  words(`Option Some None Result Ok Err Vec Box String ToString ToOwned Clone Copy Send Sync Sized Drop Fn
FnMut FnOnce Iterator IntoIterator Extend DoubleEndedIterator ExactSizeIterator Default PartialEq Eq PartialOrd Ord
AsRef AsMut Into From TryFrom TryInto FromIterator drop std core alloc u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128
isize f32 f64 bool char str`);

type Crate = Readonly<{ name: string; directory: string; library: string; manifest: string }>;

function crates(tree: Tree): Crate[] {
  return tree.remember("crates", () =>
    [...tree.paths()].flatMap((path) => {
      if (baseName(path) !== "Cargo.toml") return [];
      const manifest = tree.text(path) ?? "";
      const section = (name: string) =>
        new RegExp(`^\\[${name}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, "m").exec(manifest)?.[1] ?? "";
      const value = (from: string, name: string) =>
        new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, "m").exec(from)?.[1];
      const name = value(section("package"), "name");
      if (!name) return [];
      const directory = directoryOf(path);
      const library = joinPath(directory, value(section("lib"), "path") ?? "src/lib.rs") ?? "";
      const called = value(section("lib"), "name") ?? name;
      return [{ name: called.replaceAll("-", "_"), directory, library, manifest }];
    }),
  );
}

const crateOf = (tree: Tree, path: string): Crate | undefined =>
  crates(tree)
    .filter(({ directory }) => directory === "" || path.startsWith(`${directory}/`))
    .sort((a, b) => b.directory.length - a.directory.length)[0];

const moduleId = (path: string, scope: string) => `${path}\0${scope}`;
const splitId = (id: string) => id.split("\0") as [string, string];
const moduleOf = (path: string, scope = ""): Entity => ({ kind: "module", id: moduleId(path, scope) });

function isRoot(tree: Tree, path: string): boolean {
  const crate = crateOf(tree, path);
  if (!crate) return false;
  const inside = path.slice(crate.directory ? crate.directory.length + 1 : 0);
  return (
    path === crate.library ||
    /^(src\/main\.rs|build\.rs|(src\/bin|tests|examples|benches)\/([^/]+|[^/]+\/main)\.rs)$/.test(inside)
  );
}

const scopeOf = (node: Node): string => {
  const names: string[] = [];
  for (let at = node.parent; at; at = at.parent)
    if (at.type === "mod_item") names.unshift(child(at, "name")?.text ?? "");
  return names.join(".");
};

/** Modules a file declares, by scope and name: the node of each. */
const modulesIn = (resolver: Resolver, file: SourceFile) =>
  resolver.tree.remember(`modules ${file.path}`, () => {
    const found = new Map<string, Node[]>();
    const visit = (node: Node) => {
      if (node.type === "mod_item") {
        const path = [scopeOf(node), child(node, "name")?.text].filter(Boolean).join(".");
        found.set(path, [...(found.get(path) ?? []), node]);
      }
      if (/^(source_file|mod_item|declaration_list)$/.test(node.type)) node.children.forEach(visit);
    };
    visit(file.root);
    return found;
  });

/** Directory holding the files of a module's own modules. */
function directoryFor(tree: Tree, path: string, scope: string): string {
  const inner = scope ? scope.split(".") : [];
  const own =
    isRoot(tree, path) || baseName(path) === "mod.rs" ? directoryOf(path) : path.replace(/\.rs$/, "");
  return joinPath(own, ...inner) ?? "";
}

/** A module declared in another: "none" if there is none of that name. */
function childModule(resolver: Resolver, path: string, scope: string, name: string): Entity | "none" {
  const { tree } = resolver;
  const file = tree.file(path);
  if (!file) return undefined;
  const inner = scope ? `${scope}.${name}` : name;
  const declared = modulesIn(resolver, file).get(inner) ?? [];
  const [only, ...others] = declared;
  if (!only) return "none";
  if (others.length > 0 || tree.text(path)?.includes("#[path")) return undefined;
  if (child(only, "body")) return moduleOf(path, inner);
  const directory = directoryFor(tree, path, scope);
  const files = [`${name}.rs`, `${name}/mod.rs`].flatMap((file) => {
    const found = joinPath(directory, file);
    return found && tree.has(found) ? [found] : [];
  });
  return files.length === 1 && files[0] ? moduleOf(files[0]) : undefined;
}

function parentModule(resolver: Resolver, path: string, scope: string): Entity {
  if (scope) return moduleOf(path, scope.split(".").slice(0, -1).join("."));
  const { tree } = resolver;
  if (isRoot(tree, path)) return undefined;
  const isDirectory = baseName(path) === "mod.rs";
  const name = isDirectory ? baseName(directoryOf(path)) : baseName(path).replace(/\.rs$/, "");
  const directory = isDirectory ? directoryOf(directoryOf(path)) : directoryOf(path);
  const crate = crateOf(tree, path);
  const candidates = [
    `${directory}.rs`,
    ...["mod.rs", "lib.rs", "main.rs"].map((f) => joinPath(directory, f) ?? ""),
  ];
  if (crate) candidates.push(crate.library);
  const parents = [...new Set(candidates)].filter((candidate) => {
    if (!tree.has(candidate)) return false;
    const found = childModule(resolver, candidate, "", name);
    return typeof found === "object" && found.kind === "module" && found.id === moduleId(path, "");
  });
  return parents.length === 1 && parents[0] ? moduleOf(parents[0]) : undefined;
}

function rootModule(resolver: Resolver, path: string): Entity {
  let at = path;
  for (let depth = 0; depth < 20; depth++) {
    if (isRoot(resolver.tree, at)) return moduleOf(at);
    const parent = parentModule(resolver, at, "");
    if (typeof parent !== "object" || parent.kind !== "module") return undefined;
    [at] = splitId(parent.id);
  }
  return undefined;
}

/** A crate of this repository that code in a file can name. "none" if there is none of that name. */
function externalCrate(tree: Tree, from: string, name: string): Entity | "none" {
  const [crate, ...others] = crates(tree).filter((candidate) => candidate.name === name);
  if (!crate) return "none";
  const user = crateOf(tree, from);
  if (others.length > 0 || !user || !tree.has(crate.library)) return undefined;
  if (user !== crate) {
    const written = name.replaceAll("_", "[-_]");
    const line = (text: string) =>
      new RegExp(`^\\s*"?${written}"?(\\.\\w+)?\\s*=.*$|^\\[.*dependencies\\.${written}\\][^[]*`, "m").exec(
        text,
      )?.[0];
    const dependency = line(user.manifest) ?? "";
    const isShared = /workspace\s*=\s*true/.test(dependency);
    const shared = [...tree.paths()]
      .filter((path) => baseName(path) === "Cargo.toml")
      .map((path) => tree.text(path) ?? "");
    const isLocal = isShared
      ? shared.some((text) => /^\[workspace/m.test(text) && /\bpath\s*=/.test(line(text) ?? ""))
      : /\bpath\s*=/.test(dependency);
    if (!isLocal || /\bpackage\s*=/.test(dependency)) return undefined;
  }
  return moduleOf(crate.library);
}

const isModule = (entity: Entity): entity is { kind: "module"; id: string } =>
  typeof entity === "object" && entity.kind === "module";

function moduleMember(id: string, name: string, resolver: Resolver): Entity {
  const [path, scope] = splitId(id);
  const file = resolver.tree.file(path);
  if (!file) return undefined;
  if (name === "self") return { kind: "module", id };
  if (name === "super") return parentModule(resolver, path, scope);
  return resolver.inFile(name, file, scope);
}

function outside(
  name: string,
  file: SourceFile,
  resolver: Resolver,
  at: Node | undefined,
  scope: string,
): Entity {
  const module = childModule(resolver, file.path, scope, name);
  if (module !== "none") return module;
  // An included file sees, and adds, names that neither file shows. Nor does a macro show what it defines.
  const isMade = file.root.children.some(({ type, children }) =>
    [type, children[0]?.type].includes("macro_invocation"),
  );
  if (isMade || file.written.has("include")) return undefined;
  if (rootModule(resolver, file.path) === undefined) return undefined;
  if (!at) return PRELUDE.has(name) ? undefined : "missing";
  const crate = externalCrate(resolver.tree, file.path, name);
  if (crate !== "none") return crate;
  // Names of other crates are not known.
  return PRELUDE.has(name) || !/^\p{Lu}/u.test(name) ? undefined : "missing";
}

/** The first segment of a path. */
function start(leaf: Node, file: SourceFile, resolver: Resolver): Entity {
  const scope = scopeOf(leaf);
  if (leaf.type === "crate") return rootModule(resolver, file.path);
  if (leaf.type === "self") return moduleOf(file.path, scope);
  if (leaf.type === "super") return parentModule(resolver, file.path, scope);
  return resolver.inFile(leaf.text, file, scope, leaf);
}

/** What a path in a `use` leads to. */
function follow(path: Node | undefined, file: SourceFile, resolver: Resolver): Entity {
  if (!path) return undefined;
  if (path.children.length === 0) {
    // `use a::b` finds the module or crate `a`, not what this statement itself imports.
    if (path.type !== "identifier") return start(path, file, resolver);
    const module = childModule(resolver, file.path, scopeOf(path), path.text);
    if (module !== "none") return module;
    const crate = externalCrate(resolver.tree, file.path, path.text);
    return crate === "none" ? start(path, file, resolver) : crate;
  }
  const name = child(path, "name")?.text;
  return name === undefined
    ? undefined
    : resolver.memberOf(follow(child(path, "path"), file, resolver), name);
}

function importsOf(file: SourceFile, resolver: Resolver) {
  const named: Import[] = [];
  const all: { within: string; find: (name: string) => Entity }[] = [];
  const add = (tree: Node, base: () => Entity, within: string) => {
    const at = (path: Node | undefined): (() => Entity) => {
      const isFirst = tree.parent?.type !== "use_list";
      if (isFirst) return () => follow(path, file, resolver);
      const steps = (path ? compact(path) : "").split("::").filter((step) => step && step !== "self");
      return () => steps.reduce<Entity>((entity, step) => resolver.memberOf(entity, step), base());
    };
    const last = (path: Node | undefined) => (path?.children.length ? child(path, "name") : path);
    switch (tree.type) {
      case "scoped_use_list": {
        const inner = child(tree, "path") ? at(child(tree, "path")) : base;
        for (const item of child(tree, "list")?.children ?? []) add(item, inner, within);
        return;
      }
      case "use_list":
        for (const item of tree.children) add(item, base, within);
        return;
      case "use_as_clause": {
        const path = child(tree, "path");
        named.push({ name: child(tree, "alias")?.text ?? "", leaf: last(path), target: at(path), within });
        return;
      }
      case "use_wildcard": {
        const target = at(tree.children[0]);
        all.push({
          within,
          find: (name) => {
            const entity = target();
            return isModule(entity) || isType(entity) ? resolver.memberOf(entity, name) : undefined;
          },
        });
        return;
      }
      case "self": {
        const list = closest(tree, (node) => node.type === "scoped_use_list");
        named.push({ name: last(child(list, "path"))?.text ?? "", target: base, within });
        return;
      }
      case "identifier":
      case "scoped_identifier":
        named.push({ name: last(tree)?.text ?? "", leaf: last(tree), target: at(tree), within });
    }
  };
  const visit = (node: Node) => {
    if (node.type === "use_declaration") {
      const argument = child(node, "argument");
      if (argument) add(argument, () => undefined, scopeOf(node));
    } else for (const inner of node.children) if (inner.children.length > 0) visit(inner);
  };
  visit(file.root);
  return { named, all };
}

/** What `x?` and the like take out of the type a call returns. */
function unwrapped(call: Node | undefined, file: SourceFile, resolver: Resolver): Entity {
  if (!call) return undefined;
  if (call.type === "await_expression") return unwrapped(call.children[0], file, resolver);
  const decl = call.type === "call_expression" ? resolver.calledBy(call, file) : undefined;
  const type = decl?.symbol.role === "callable" ? child(decl.node, "return_type") : undefined;
  if (!decl || type?.type !== "generic_type" || !/(^|::)(Result|Option)$/.test(compact(child(type, "type"))))
    return undefined;
  const [first] = (child(type, "type_arguments")?.children ?? []).filter((c) => !/^[<>,]$/.test(c.type));
  return first && resolver.typed(first, decl.file);
}

/** Every definition of the name in some file's `impl` of a type. */
function implemented(type: Decl, name: string, resolver: Resolver): Decl[] | undefined {
  if (STANDARD_MEMBERS.has(name)) return undefined;
  const { tree } = resolver;
  const pattern = new RegExp(`\\b(fn|type|const)\\s+${name}\\b`);
  const files = tree.remember(`defines ${name}`, () =>
    [...tree.paths()].filter((path) => path.endsWith(".rs") && pattern.test(tree.text(path) ?? "")),
  );
  const { short } = type.symbol;
  const found: Decl[] = [];
  /** The `impl` and `trait` blocks of a file that define the name. */
  const blocksIn = (file: SourceFile) =>
    [...file.names].flatMap(([node, symbol]) => {
      const block = node.parent?.parent;
      return symbol.endsWith(`.${name}`) && block ? [{ block, symbol }] : [];
    });
  for (const path of files) {
    // To implement the type, a file has to name it, even if it then gives it another name.
    const file = tree.text(path)?.includes(short) ? tree.file(path) : undefined;
    if (!file) continue;
    for (const { block, symbol } of blocksIn(file)) {
      const owner = block.type === "impl_item" ? child(block, "type") : undefined;
      if (!owner) continue;
      const entity = resolver.evaluate(owner, file);
      if (typeof entity !== "object" && file.written.has(short)) return undefined;
      if (!isType(entity) || entity.decl.node !== type.node) continue;
      const decl = resolver.declared(file, symbol);
      if (!decl) return undefined;
      if (path !== type.file.path || symbol !== `${type.symbol.name}.${name}`) found.push(decl);
    }
  }
  if (found.length > 0 || type.file.symbols.has(`${type.symbol.name}.${name}`)) return found;
  // A trait may give it to the type.
  const isInTrait = tree.remember(`trait defines ${name}`, () =>
    files.some((path) => {
      const file = /\btrait\b/.test(tree.text(path) ?? "") ? tree.file(path) : undefined;
      return file !== undefined && blocksIn(file).some(({ block }) => block.type === "trait_item");
    }),
  );
  return isInTrait ? undefined : found;
}

export const rust: Rules = {
  typeWord: "type_identifier",
  uses: words(`call_expression.function arguments field_expression.value binary_expression unary_expression
    reference_expression parenthesized_expression return_expression let_declaration.value let_declaration.type
    field_initializer.value shorthand_field_initializer struct_expression.name index_expression
    assignment_expression compound_assignment_expr if_expression.condition match_expression.value match_arm.value
    for_expression.value while_expression.condition range_expression tuple_expression array_expression
    type_cast_expression try_expression await_expression block expression_statement closure_expression.body
    generic_type.type type_arguments reference_type pointer_type array_type tuple_type dynamic_type abstract_type
    trait_bounds function_item.return_type function_signature_item.return_type parameter.type field_declaration.type
    const_item.type const_item.value static_item.type static_item.value type_item.type impl_item.type impl_item.trait
    scoped_identifier.path scoped_type_identifier.path generic_function.function where_predicate let_condition.value
    base_field_initializer ordered_field_declaration_list break_expression macro_invocation.macro
    tuple_struct_pattern.type struct_pattern.type function_type match_pattern.condition enum_variant.value
    closure_expression.return_type associated_type`),
  labels: words(`field_initializer.field mod_item.name label lifetime attribute macro_rule token_tree_pattern
    token_repetition token_repetition_pattern macro_definition.name type_binding.name`),
  position(leaf) {
    const { parent, field, text: name } = leaf;
    if (closest(parent, (node) => /^(inner_)?attribute_item$|^macro_definition$/.test(node.type)))
      return "label";
    if (parent?.type === "token_tree") {
      const macro = closest(parent, (node) => node.type === "macro_invocation");
      return PLAIN_MACROS.has(compact(child(macro, "macro")).split("::").at(-1) ?? "") ? "label" : "unknown";
    }
    if (parent?.type === "field_pattern") return leaf.type === "field_identifier" ? "label" : undefined;
    // In a pattern, a capital means a constant or a case.
    const isPattern = field === "pattern" || /_pattern$/.test(parent?.type ?? "");
    return isPattern && leaf.type === "identifier" && /^\p{Lu}/u.test(name) ? "use" : undefined;
  },
  importing: /^(use_declaration|extern_crate_declaration)$/,
  blocks:
    /^(block|match_arm|closure_expression|for_expression|if_expression|while_expression|function_item)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    switch (parent?.type) {
      case "let_declaration":
        return field === "pattern"
          ? { type: child(parent, "type"), value: child(parent, "value") }
          : undefined;
      case "parameter":
        return field === "pattern" ? { type: child(parent, "type") } : undefined;
      case "mut_pattern": {
        const around = parent.parent;
        if (around?.type === "let_declaration")
          return { type: child(around, "type"), value: child(around, "value") };
        return {};
      }
      case "for_expression":
      case "let_condition":
        return field === "pattern" ? {} : undefined;
      case "match_pattern":
        return field === "condition" ? undefined : {};
      case "tuple_struct_pattern":
        return field === "type" ? undefined : {};
      case "field_pattern":
      case "closure_parameters":
      case "tuple_pattern":
      case "ref_pattern":
      case "captured_pattern":
      case "reference_pattern":
      case "slice_pattern":
      case "or_pattern":
        return {};
    }
    return field === "name" && /_item$/.test(parent?.type ?? "") ? {} : undefined;
  },
  member(node) {
    if (node.type === "field_expression") {
      const [object, name] = [child(node, "value"), child(node, "field")];
      return object && name ? { object, name } : undefined;
    }
    if (!/^scoped_(type_)?identifier$/.test(node.type)) return undefined;
    const [object, name] = [child(node, "path"), child(node, "name")];
    return object && name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "call_expression" ? child(node, "function") : undefined),
  made: (node) => (node.type === "struct_expression" ? child(node, "name") : undefined),
  callsMake: true,
  inner(node) {
    switch (node.type) {
      case "reference_expression":
        return child(node, "value");
      case "parenthesized_expression":
        return node.children[1];
      case "generic_function":
        return child(node, "function");
      case "reference_type":
        return child(node, "type");
      case "dynamic_type":
      case "abstract_type":
        return child(node, "trait");
      case "generic_type": {
        const type = child(node, "type");
        if (!/^((std::)?(sync::|rc::|boxed::))?(Arc|Rc|Box)$/.test(compact(type))) return type;
        return child(node, "type_arguments")?.children[1];
      }
    }
    return undefined;
  },
  typeOf: (node) =>
    child(
      node,
      node.type === "function_item" || node.type === "function_signature_item" ? "return_type" : "type",
    ),
  aliased: (node) => (node.type === "type_item" ? child(node, "type") : undefined),
  special(node, file, resolver) {
    if (node.type === "try_expression") return unwrapped(node.children[0], file, resolver);
    if (node.type === "call_expression") {
      const callee = child(node, "function");
      const isUnwrap =
        callee?.type === "field_expression" && /^(unwrap|expect)$/.test(child(callee, "field")?.text ?? "");
      return isUnwrap ? unwrapped(child(callee, "value"), file, resolver) : "none";
    }
    const isPath = /^scoped_(type_)?identifier$/.test(node.parent?.type ?? "") && node.field === "path";
    if (node.type === "crate" || node.type === "super" || (node.type === "self" && isPath))
      return start(node, file, resolver);
    // A path starts at a type or module, whatever variable has the same name.
    if (isPath && node.type === "identifier" && node.text !== "Self") {
      if (resolver.local(node, file) !== "none") return undefined;
      const found = start(node, file, resolver);
      const isValue = typeof found === "object" && found.kind === "symbol" && !isType(found);
      return isValue ? undefined : found;
    }
    if (node.parent?.type === "macro_invocation" && node.field === "macro") {
      const found = start(node, file, resolver);
      return isType(found) && found.decl.node.type === "macro_definition" ? found : undefined;
    }
    if (node.type !== "self" && node.text !== "Self") return "none";
    const around = closest(node, (at) => /^(impl|trait)_item$/.test(at.type));
    let type: Entity;
    if (around?.type === "trait_item") {
      const decl = resolver.declared(file, file.names.get(around) ?? "");
      type = decl && { kind: "symbol", decl };
    } else {
      const written = child(around, "type");
      type = written && resolver.evaluate(written, file);
    }
    if (!isType(type)) return undefined;
    return node.type === "self" ? { kind: "value", decl: type.decl } : type;
  },
  hides: true,
  listsCases(type) {
    const path = type.parent;
    if (type.field !== "path" || !path || !/^scoped_/.test(path.type)) return false;
    // Every arm must be a case written out: `Err(Kind::A)` or a variable leaves room for the rest.
    const caseOf = (pattern: Node): boolean => {
      const inner = pattern.children[0];
      if (pattern.type === "match_pattern") return inner !== undefined && caseOf(inner);
      if (pattern.type === "or_pattern")
        return pattern.children.every((part) => part.text === "|" || caseOf(part));
      if (/^(tuple_)?struct_pattern$/.test(pattern.type)) return inner !== undefined && caseOf(inner);
      return /^scoped_/.test(pattern.type) && compact(child(pattern, "path")) === compact(type);
    };
    const outermost = closest(path, (node) => node.type === "match_pattern");
    const arms = outermost?.parent?.parent?.children.filter((arm) => arm.type === "match_arm") ?? [];
    return arms.length > 0 && arms.every((arm) => caseOf(child(arm, "pattern") ?? arm));
  },
  parents: /^impl_item\.trait$/,
  // The fields of `struct A(B)` are numbers, not symbols.
  members: (type, name, resolver) => (/^\d/.test(name) ? undefined : implemented(type, name, resolver)),
  supplied: rustSupplies,
  scopeOf,
  imports: importsOf,
  outside: (name, file, resolver, at) => outside(name, file, resolver, at, at ? scopeOf(at) : ""),
  moduleMember(id, name, resolver) {
    const [path, scope] = splitId(id);
    const own = moduleMember(id, name, resolver);
    const module = childModule(resolver, path, scope, name);
    // A module and a function can share a name.
    const isSymbol = typeof own === "object" && own.kind === "symbol";
    if (isSymbol && module !== "none") return undefined;
    if (own !== "missing") return own;
    return module === "none" ? "missing" : module;
  },
};
