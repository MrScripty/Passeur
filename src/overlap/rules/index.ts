/** How a language family finds what a name refers to. Families without rules get no `changed-dependency` warnings. */
import { type Finder, Resolver, type Rules } from "../resolver.ts";
import type { Tree } from "../tree.ts";
import { csharp } from "./csharp.ts";
import { python } from "./python.ts";
import { rust } from "./rust.ts";
import { shell } from "./shell.ts";

const families: Readonly<Record<string, Rules>> = {
  csharp,
  python,
  rust,
  shell,
};

export const isFollowed = (family: string): boolean => family === "script" || Object.hasOwn(families, family);

/**
 * `paths` are the files whose references will be asked for. `earlier` is a tree whose modules are known to
 * have been part of the repository.
 */
export type Find = (tree: Tree, paths: readonly string[], earlier?: Tree) => Finder;

export async function finderFor(family: string): Promise<Find> {
  if (family === "script") return (await import("../script.ts")).find; // the compiler is large
  const rules = families[family];
  if (!rules) throw new Error(`no rules for ${family}`);
  return (tree, _paths, earlier) => new Resolver(tree, rules, earlier);
}
