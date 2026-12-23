import type { Decl, Entity, Resolver } from "../resolver.ts";
import type { SourceFile, Tree } from "../tree.ts";

const DEFINING =
  "class|interface|enum|record|struct|trait|object|module|delegate|typealias|fun|function|const|val|var|def";

/**
 * Every definition of a name in files of a kind, outside other definitions. For languages where a definition's
 * package is not decided by its path.
 */
export function definitions(
  resolver: Resolver,
  extension: RegExp,
  name: string,
  inside: (file: SourceFile) => string,
): { decl: Decl | undefined; space: string }[] {
  const { tree } = resolver;
  return tree.remember(`definitions ${extension} ${name}`, () => {
    if (!/^\w+$/.test(name)) return [];
    const pattern = new RegExp(
      `\\b(${DEFINING})\\s+(<[^>]*>\\s*|[\\w.]+\\s+)?([\\w.]+\\.)?${name}\\b|^\\s*${name}\\s*=`,
      "m",
    );
    return candidates(tree, extension, pattern).flatMap((file) => {
      const found = [];
      for (const [path, symbol] of file.symbols) {
        if (symbol.short !== name) continue;
        const spaces = path.split(".").slice(0, -1).join(".");
        if (spaces && file.symbols.has(spaces)) continue; // a member
        const space = [inside(file), spaces].filter(Boolean).join(".");
        found.push({ decl: resolver.declared(file, path), space });
      }
      return found;
    });
  });
}

const candidates = (tree: Tree, extension: RegExp, pattern: RegExp): SourceFile[] =>
  [...tree.paths()].flatMap((path) => {
    if (!extension.test(path) || !pattern.test(tree.text(path) ?? "")) return [];
    return tree.file(path) ?? [];
  });

/** The one definition found, "missing" if there is none, and nothing if there are several. */
export function only(found: readonly { decl: Decl | undefined }[]): Entity {
  const [first, ...others] = found;
  if (!first) return "missing";
  return others.length === 0 && first.decl ? { kind: "symbol", decl: first.decl } : undefined;
}

/**
 * A name that is not found may come from outside the repository. It is only missing if it was here before, as
 * the same search in the earlier tree tells.
 */
export function orUnknown(resolver: Resolver, search: (resolver: Resolver) => Entity): Entity {
  const found = search(resolver);
  if (found !== "missing") return found;
  const before = resolver.past && search(resolver.past);
  return typeof before === "object" ? "missing" : undefined;
}
