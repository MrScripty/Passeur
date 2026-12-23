import type { Resolver, Rules } from "../resolver.ts";
import { directoryOf, joinPath, type Tree } from "../tree.ts";
import { only, orUnknown } from "./declared.ts";
import { words } from "./words.ts";

/** Scripts a script reads in, directly or not. Undefined if it is not certain which. */
const sourced = (tree: Tree, path: string): readonly string[] | undefined =>
  tree.remember(`sources ${path}`, () => {
    const found = new Set<string>([path]);
    for (const at of found)
      for (const [, written = ""] of (tree.text(at) ?? "").matchAll(
        /^[ \t]*(?:source|\.)[ \t]+(.+?)[ \t]*$/gm,
      )) {
        // What follows the last expansion is the part that is written out, as in "$(dirname "$0")/lib.sh".
        const tail = /([\w./-]+)["']?(\s*(\|\||&&|;|#).*)?$/.exec(written)?.[1] ?? "";
        const isBeside = tail.startsWith("/")
          ? /dirname|SOURCE|DIR|HERE|ROOT/i.test(written)
          : !written.includes("$");
        const beside = isBeside ? joinPath(directoryOf(at), tail) : undefined;
        const others = [...tree.paths()].filter((other) =>
          `/${other}`.endsWith(`/${tail.replace(/^\.?\//, "")}`),
        );
        const target =
          beside !== undefined && tree.has(beside) ? beside : others.length === 1 ? others[0] : undefined;
        if (!target) return undefined;
        found.add(target);
      }
    return [...found];
  });

const command = (path: string, name: string) => (resolver: Resolver) => {
  const files = sourced(resolver.tree, path);
  if (!files) return undefined;
  return only(
    files.flatMap((other) => {
      const file = resolver.tree.file(other);
      return file?.symbols.has(name) ? [{ decl: resolver.declared(file, name) }] : [];
    }),
  );
};

export const shell: Rules = {
  uses: words("command_name"),
  // Words are text, and variables are not commands.
  labels: words(
    "command variable_assignment simple_expansion expansion for_statement array declaration_command",
  ),
  blocks: /^function_definition$/,
  binds: (leaf) => (leaf.parent?.type === "function_definition" ? {} : undefined),
  member: () => undefined,
  called: () => undefined,
  inner: () => undefined,
  typeOf: () => undefined,
  imports: () => ({ named: [], all: [] }),
  outside: (name, file, resolver) => orUnknown(resolver, command(file.path, name)),
  moduleMember: () => undefined,
};
