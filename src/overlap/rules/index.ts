/** How each language family finds what a name refers to. */
import { type Finder, Resolver, type Rules } from "../resolver.ts";
import type { Tree } from "../tree.ts";
import { cpp } from "./cpp.ts";
import { csharp } from "./csharp.ts";
import { go } from "./go.ts";
import { java } from "./java.ts";
import { kotlin } from "./kotlin.ts";
import { lua } from "./lua.ts";
import { odin } from "./odin.ts";
import { php } from "./php.ts";
import { python } from "./python.ts";
import { ruby } from "./ruby.ts";
import { rust } from "./rust.ts";
import { shell } from "./shell.ts";
import { zig } from "./zig.ts";

const families: Readonly<Record<string, Rules>> = {
  cpp,
  csharp,
  go,
  java,
  kotlin,
  lua,
  odin,
  php,
  python,
  ruby,
  rust,
  shell,
  zig,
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
