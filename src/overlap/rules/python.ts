import type { Entity, Import, Resolver, Rules } from "../resolver.ts";
import { child, childOf, closest, compact, leaves, type Node } from "../syntax.ts";
import { directoryOf, joinPath, type SourceFile, type Tree } from "../tree.ts";
import { pythonSupplies } from "./supplied.ts";
import { words } from "./words.ts";

const STANDARD =
  words(`__future__ _thread abc argparse array ast asyncio atexit base64 bdb binascii bisect builtins
bz2 calendar cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib
contextvars copy copyreg cProfile csv ctypes curses dataclasses datetime dbm decimal difflib dis doctest email
encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt
getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools
json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap modulefinder multiprocessing netrc
numbers operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib posix pprint profile
pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib resource runpy sched secrets select
selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string stringprep
struct subprocess symtable sys sysconfig syslog tabnine tarfile tempfile termios test textwrap threading time timeit
tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing typing_extensions unicodedata
unittest urllib uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xml xmlrpc zipapp zipfile zipimport
zlib zoneinfo`);

const packages = (tree: Tree) =>
  tree.remember("python directories", () => {
    const found = new Set<string>();
    for (const path of tree.paths())
      if (path.endsWith(".py"))
        for (let at = directoryOf(path); at && !found.has(at); at = directoryOf(at)) found.add(at);
    return found;
  });

/** The module at a path without extension: a file, or a directory as `path/`. */
function moduleAt(tree: Tree, path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const files = [`${path}.py`, `${path ? `${path}/` : ""}__init__.py`].filter((file) => tree.has(file));
  if (files.length > 1) return undefined;
  return files[0] ?? (packages(tree).has(path) ? `${path}/` : undefined);
}

/** Directories Python would look in for the modules a file imports. */
function roots(tree: Tree, path: string): string[] {
  const own = directoryOf(path);
  const found = new Set(["", "src"]);
  // A file outside a package can be run as a script, and then finds what is beside it.
  if (!tree.has(joinPath(own, "__init__.py") ?? "")) found.add(own);
  let top = own;
  while (top && tree.has(`${top}/__init__.py`)) top = directoryOf(top);
  found.add(top);
  return [...found];
}

function findModule(tree: Tree, from: string, name: string): string | undefined {
  const [, dots = "", rest = ""] = /^(\.*)(.*)$/.exec(name) ?? [];
  const parts = rest.split(".").filter(Boolean);
  if (dots) {
    const up = Array.from({ length: dots.length - 1 }, () => "..");
    return moduleAt(tree, joinPath(directoryOf(from), ...up, ...parts));
  }
  if (STANDARD.has(parts[0] ?? "")) return undefined;
  const found = new Set<string>();
  for (const root of roots(tree, from)) {
    const module = moduleAt(tree, joinPath(root, ...parts));
    if (module) found.add(module);
  }
  const [only, ...others] = found;
  return others.length === 0 ? only : undefined;
}

function moduleNamed(resolver: Resolver, from: string, name: string): Entity {
  const id = findModule(resolver.tree, from, name);
  if (id) return { kind: "module", id };
  return resolver.past && findModule(resolver.past.tree, from, name) ? "missing" : undefined;
}

function moduleMember(id: string, name: string, resolver: Resolver): Entity {
  if (/^__\w+__$/.test(name)) return undefined; // every module has some
  const { tree } = resolver;
  const directory = /(^|\/)(__init__\.py)?$/.test(id) ? directoryOf(id) : undefined;
  const inner = directory === undefined ? undefined : moduleAt(tree, joinPath(directory, name));
  if (id.endsWith("/") || id === "") return inner ? { kind: "module", id: inner } : undefined;
  const file = tree.file(id);
  if (!file) return undefined;
  const own = file.symbols.has("__getattr__") ? undefined : resolver.inFile(name, file);
  if (own === "missing" && inner) return { kind: "module", id: inner };
  // The package may import its own module of that name.
  const same = typeof own === "object" && own.kind === "module" && own.id === inner;
  return inner && !same ? undefined : own;
}

const named = (node: Node) => node.children.filter((c) => c.field === "name");

function importsOf(file: SourceFile, resolver: Resolver) {
  const found: Import[] = [];
  const packagesNamed = new Set<string>();
  const all: { find: (name: string) => Entity }[] = [];
  const visit = (node: Node) => {
    if (node.type === "import_statement") {
      for (const item of named(node)) {
        const name = compact(child(item, "name") ?? item);
        const alias = child(item, "alias")?.text;
        const top = alias ?? name.split(".")[0] ?? "";
        // Importing several modules of one package names the package several times.
        if (!alias && packagesNamed.has(top)) continue;
        if (!alias) packagesNamed.add(top);
        found.push({ name: top, target: () => moduleNamed(resolver, file.path, alias ? name : top) });
      }
    } else if (node.type === "import_from_statement") {
      const from = compact(child(node, "module_name"));
      const get = (name: string): Entity => {
        const module = moduleNamed(resolver, file.path, from);
        return typeof module === "object" && module.kind === "module"
          ? moduleMember(module.id, name, resolver)
          : module;
      };
      for (const item of named(node)) {
        const leaf = [...leaves(child(item, "name") ?? item)][0];
        const name = leaf?.text ?? "";
        found.push({ name: child(item, "alias")?.text ?? name, leaf, target: () => get(name) });
      }
      if (childOf(node, "wildcard_import")) {
        all.push({
          find: (name) => {
            if (name.startsWith("_")) return "missing";
            const module = moduleNamed(resolver, file.path, from);
            if (typeof module !== "object" || module.kind !== "module") return module;
            return resolver.tree.file(module.id)?.symbols.has("__all__") ? undefined : get(name);
          },
        });
      }
    } else for (const inner of node.children) if (inner.children.length > 0) visit(inner);
  };
  visit(file.root);
  return { named: found, all };
}

const PLAIN_DECORATORS = /^@ (staticmethod|classmethod|abstractmethod|abc \. abstractmethod|override)$/;

export const python: Rules = {
  uses: words(`call.function argument_list attribute.object binary_operator boolean_operator not_operator
    unary_operator comparison_operator return_statement type expression_statement keyword_argument.value subscript
    list tuple dictionary pair set parenthesized_expression conditional_expression await yield if_statement.condition
    while_statement.condition elif_clause.condition assert_statement raise_statement for_statement.right
    for_in_clause.right if_clause list_comprehension.body generator_expression.body set_comprehension.body
    interpolation.expression assignment.right expression_list augmented_assignment.right default_parameter.value
    typed_default_parameter.value named_expression.value decorator slice list_splat dictionary_splat lambda.body
    with_item.value as_pattern except_clause generic_type type_parameter union_type match_statement.subject`),
  labels: words("keyword_argument.name keyword_pattern"),
  position(leaf) {
    // `with a as (b, c)` and `del (a, b)` are written like values.
    const outer = closest(
      leaf.parent,
      (node) => !/^(tuple|list|list_splat|parenthesized_expression)$/.test(node.type),
    );
    return outer && /^(as_pattern_target|delete_statement)$/.test(outer.type) ? "unknown" : undefined;
  },
  importing: /^import_(from_)?statement$/,
  blocks: /^(function_definition|lambda|.*_comprehension|generator_expression)$/,
  binds(leaf) {
    const { parent, field } = leaf;
    switch (parent?.type) {
      case "assignment":
        return field === "left" ? { type: child(parent, "type"), value: child(parent, "right") } : undefined;
      case "typed_parameter":
        return { type: child(parent, "type") };
      case "typed_default_parameter":
        return field === "name" ? { type: child(parent, "type") } : undefined;
      case "default_parameter":
      case "named_expression":
      case "function_definition":
      case "class_definition":
        return field === "name" ? {} : undefined;
      case "augmented_assignment":
      case "for_statement":
      case "for_in_clause":
        return field === "left" ? {} : undefined;
      case "parameters":
      case "lambda_parameters":
      case "list_splat_pattern":
      case "dictionary_splat_pattern":
      case "pattern_list":
      case "tuple_pattern":
      case "as_pattern_target":
        return {};
    }
    return undefined;
  },
  member(node) {
    const [object, name] = [child(node, "object"), child(node, "attribute")];
    return node.type === "attribute" && object && name ? { object, name } : undefined;
  },
  called: (node) => (node.type === "call" ? child(node, "function") : undefined),
  callsMake: true,
  inner(node) {
    if (node.type === "await") return node.children.at(-1);
    if (node.type === "parenthesized_expression") return node.children[1];
    if (node.type === "type" && node.children.length === 1) return node.children[0];
    if (node.type === "generic_type" && node.children[0]?.text === "Optional")
      return childOf(node.children[1], "type");
    if (node.type === "binary_operator" && childOf(node, "|") && closest(node, (n) => n.type === "type")) {
      const some = [child(node, "left"), child(node, "right")].filter((side) => side?.type !== "none");
      return some.length === 1 ? some[0] : undefined;
    }
    return undefined;
  },
  typeOf(node) {
    if (node.type !== "function_definition") return child(node, "type");
    const around = node.parent?.type === "decorated_definition" ? node.parent : undefined;
    const decorators = around?.children.filter((c) => c.type === "decorator") ?? [];
    const plain = decorators.every((c) => PLAIN_DECORATORS.test([...leaves(c)].map((l) => l.text).join(" ")));
    return plain ? child(node, "return_type") : undefined;
  },
  initial: (node) => (node.type === "assignment" ? child(node, "right") : undefined),
  aliases: true,
  self: words("self"),
  selfType: words("cls"),
  hides: true,
  parents: /^argument_list\./,
  parentsOf: (type) =>
    (child(type, "superclasses")?.children ?? []).filter((c) => !/^([(),]|keyword_argument)$/.test(c.type)),
  attribute(type, name, resolver) {
    const found = (type.file.written.get(name) ?? []).flatMap((leaf) => {
      const access = leaf.parent;
      if (access?.type !== "attribute" || child(access, "object")?.text !== "self") return [];
      const owner = closest(access, (node) => node.type === "class_definition");
      if (owner !== type.node || access.field !== "left") return [];
      return access.parent ? [access.parent] : [];
    });
    const [only, ...others] = found;
    if (!only) return "none";
    if (others.length > 0 || only.type !== "assignment") return undefined;
    const declared = child(only, "type");
    if (declared) return resolver.typed(declared, type.file);
    const value = child(only, "right");
    const entity = value && resolver.evaluate(value, type.file);
    return typeof entity === "object" && entity.kind === "value" ? entity : undefined;
  },
  supplied: pythonSupplies,
  imports: importsOf,
  moduleMember,
};
