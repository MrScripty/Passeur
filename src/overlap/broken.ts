/** Finds code that one side adds and that the other side's changes break once both are merged. */
import { setImmediate } from "node:timers/promises";
import type { OverlapFinding } from "../store.ts";
import { breaks, breaksCall, type Contract, implementsStill, isSame, type Setting } from "./contract.ts";
import { languageOf } from "./languages.ts";
import type { Decl, Reference } from "./resolver.ts";
import { finderFor, isFollowed } from "./rules/index.ts";
import type { FileSymbol } from "./symbols.ts";
import { text } from "./syntax.ts";
import { type Blobs, type SourceFile, Tree } from "./tree.ts";

export type Change = Readonly<{
  path: string;
  family: string;
  before: FileSymbol | undefined;
  after: FileSymbol | undefined;
}>;

/** What one side changed since the common ancestor. */
export type Side = Readonly<{
  files: ReadonlySet<string>;
  /** By path and symbol name. */
  changes: ReadonlyMap<string, Change>;
  /** Files that mention a name more often than before, by language family and name. */
  mentions: ReadonlyMap<string, readonly string[]>;
  /** Files whose symbols were not compared, and why. */
  unread: ReadonlyMap<string, string>;
}>;

/** A symbol used in more files than this is judged by the first of them. */
const MAX_CHECKED_FILES = 60;

export const key = (...parts: string[]): string => parts.join("\0");

/** Undoes the spacing between tokens well enough to read. */
const tidy = (tokens: string[]) =>
  tokens
    .join(" ")
    .replace(/ (?=[),;:?\]>.]|\((?!.* =>)|[<[])/g, "")
    .replace(/([([<.&@#]|::) /g, "$1");

/** Shows what differs between two signatures, whole if they are short. */
function difference(before: string, after: string): string {
  const [old, now] = [before.split(/\s+/), after.split(/\s+/)];
  let [start, end] = [0, 0];
  while (start < Math.min(old.length, now.length) && old[start] === now[start]) start++;
  while (end < Math.min(old.length, now.length) - start && old.at(-1 - end) === now.at(-1 - end)) end++;
  const show = (tokens: string[]) => {
    if (tokens.length <= 25) return `\`${tidy(tokens)}\``;
    const [from, to] = [Math.max(0, start - 4), Math.min(tokens.length, tokens.length - end + 4)];
    const middle = tidy(tokens.slice(from, Math.min(to, from + 40)));
    return `\`${from > 0 ? "… " : ""}${middle}${to < tokens.length || to > from + 40 ? " …" : ""}\``;
  };
  return `${show(old)} → ${show(now)}`;
}

const isChanged = (before: FileSymbol, after: FileSymbol) =>
  before.signature !== after.signature || JSON.stringify(before.needs) !== JSON.stringify(after.needs);

/** Whether a class must itself define all that the one thing it implements asks for. */
function isPlainClass(file: SourceFile, place: string, family: string): boolean {
  if (family === "rust") return true;
  const node = file.nodes.get(place);
  if (!node) return false;
  let header = text(node).split(family === "python" ? ") :" : "{")[0] ?? "";
  if (family !== "python") header = header.replace(/\([^()]*\)/g, "");
  for (let last = ""; last !== header; ) [last, header] = [header, header.replace(/<[^<>]*>/g, "")];
  // Something else may supply the member, or leave it to others.
  const isAlone = !header.includes(",") && !/\bextends\b.*\bimplements\b/.test(header);
  return isAlone && !/^(interface|trait)|\b(abstract|partial|ABC|metaclass)\b|[@[]/.test(header);
}

/** What the change means for one use of the symbol, or undefined if the use still fits. */
function effect(from: Decl, to: Decl, reference: Reference, tree: Tree, path: string): string | undefined {
  const [before, after, file] = [from.symbol, to.symbol, tree.file(path)];
  const { use, role, isImport, written, place } = reference;
  if (!file || isImport) return undefined;
  const { family = "" } = languageOf(path) ?? {};
  const isPlain = (one: string, source = "") =>
    /\.[cm]?jsx?$/.test(one) || (/\.(vue|svelte)$/.test(one) && !/<script[^>]*\blang=["']ts/.test(source));
  const isLoose =
    family === "script" && (isPlain(path, tree.text(path)) || isPlain(to.file.path, tree.text(to.file.path)));
  const owner = before.name.split(".").at(-2);
  const isThroughType = owner !== undefined && new RegExp(`(^|\\W)${owner}\\s*(\\.|::)[^.:]*$`).test(written);
  const setting: Setting = { family, isLoose, isThroughType };
  const changed = `changes it: ${difference(before.signature, after.signature)}`;
  const { needs: old } = before;
  const { needs: now } = after;
  const list = (names: string[]) => names.map((name) => `\`${name}\``).join(", ");
  switch (role) {
    case "construct": {
      const [had, has] = [old.construct?.parameters, now.construct?.parameters];
      if (!had || !has || !breaksCall(had, has, use.call, setting)) return undefined;
      const names = (parameters: NonNullable<Contract["parameters"]>) =>
        `\`(${parameters.map((p) => `${p.name}${p.isOptional ? "?" : ""}${p.type ? `: ${tidy(p.type.split(" "))}` : ""}`).join(", ")})\``;
      return `changes what making one takes: ${names(had)} → ${names(has)}`;
    }
    case "implement": {
      const names = Object.entries(now.implement).flatMap(([name, contract]) => {
        const had = old.implement[name];
        if (had && isSame(had, contract)) return [];
        const own = file.symbols.get(`${place}.${name}`);
        if (own) return implementsStill(own.contract, contract, family) ? [] : [name];
        return had || file.written.has(name) || [...file.symbols.values()].some(({ short }) => short === name)
          ? []
          : [name];
      });
      return names.length > 0 && isPlainClass(file, place, family)
        ? `changes what implementing it takes: ${list(names)}`
        : undefined;
    }
    case "match": {
      const names = now.match.filter((name) => !old.match.includes(name) && !file.written.has(name));
      return names.length > 0 ? `adds cases to it: ${list(names)}` : undefined;
    }
  }
  return breaks(before.contract, after.contract, use, setting) ? changed : undefined;
}

type Commits = Readonly<{
  base: string;
  tip: string;
  changer: string;
  merged: string;
  conflicts: ReadonlySet<string>;
}>;

const idOf = ({ file, symbol }: Decl) => key(file.path, symbol.name);
const declOf = ({ target }: Reference): Decl | undefined =>
  typeof target === "object" && target.kind === "symbol" ? target.decl : undefined;

/** Changes by `changer` to what other code relies on, where `user` has added code relying on it. */
export async function brokenUses(
  repo: string,
  commits: Commits,
  changer: Side,
  user: Side,
  names: Readonly<{ changer: string; user: string }>,
  blobs: Blobs,
): Promise<OverlapFinding[]> {
  // Most comparisons end here, without reading any more files.
  const wanted = new Map<string, Map<string, Set<string>>>(); // names by file, by family
  for (const { family, before, after } of changer.changes.values()) {
    if (!before || !isFollowed(family)) continue;
    if (after && !isChanged(before, after)) continue;
    for (const path of user.mentions.get(key(family, before.short)) ?? []) {
      if (commits.conflicts.has(path)) continue;
      const files = wanted.get(family) ?? new Map<string, Set<string>>();
      files.set(path, (files.get(path) ?? new Set()).add(before.short));
      wanted.set(family, files);
    }
  }
  if (wanted.size === 0) return [];

  const families = new Set(wanted.keys());
  const [base, tip, merged] = [
    await Tree.open(repo, commits.base, families, blobs),
    await Tree.open(repo, commits.tip, families, blobs),
    await Tree.open(repo, commits.merged, families, blobs),
  ];
  const isWhole = (family: string) =>
    merged.isWhole(family) && ![...commits.conflicts].some((path) => languageOf(path)?.family === family);
  /**
   * The changer's own code is taken to work. If it uses the symbol in a way that would be called broken, what
   * is called broken is not.
   */
  const isDisproved = async (before: Decl, uses: readonly Reference[]): Promise<boolean> => {
    const { short } = before.symbol;
    const { family = "" } = languageOf(before.file.path) ?? {};
    const tree = await Tree.open(repo, commits.changer, new Set([family]), blobs);
    const paths = [...tree.paths()]
      .filter((path) => languageOf(path)?.family === family && tree.text(path)?.includes(short))
      .slice(0, MAX_CHECKED_FILES);
    const own = (await finderFor(family))(tree, paths, base);
    for (const path of paths) {
      await setImmediate();
      for (const reference of own.references(path, new Set([short]))) {
        const { target } = reference;
        if (target === "missing" && uses.some(({ written }) => written === reference.written)) return true;
        const decl = declOf(reference);
        if (decl && idOf(decl) === idOf(before) && effect(before, decl, reference, tree, path)) return true;
      }
    }
    return false;
  };
  const broken = new Map<string, { before: Decl; what: string; places: Set<string>; uses: Reference[] }>();
  for (const [family, files] of wanted) {
    const find = await finderFor(family);
    const inTip = find(tip, [...files.keys()]);
    const candidates = new Map<string, Reference[]>();
    for (const [path, shorts] of files) {
      await setImmediate(); // resolving is synchronous; let the runner attend to its agent
      const added = inTip.references(path, shorts);
      const isChanged = (reference: Reference) => {
        const decl = declOf(reference);
        return decl !== undefined && changer.changes.has(idOf(decl));
      };
      if (added.some(isChanged)) candidates.set(path, added);
    }
    const paths = [...candidates.keys()];
    const [inBase, inMerged] = [find(base, paths), find(merged, paths, tip)];
    for (const [path, added] of candidates) {
      await setImmediate();
      const shorts = files.get(path) ?? new Set();
      const old = inBase.references(path, shorts);
      const later = inMerged.references(path, shorts);
      for (const reference of added) {
        const before = declOf(reference);
        if (!before || !changer.changes.has(idOf(before))) continue;
        const id = idOf(before);
        const same = (other: Reference) => {
          const decl = declOf(other);
          return decl !== undefined && idOf(decl) === id;
        };
        const isLike = (other: Reference) =>
          other.place === reference.place &&
          other.written === reference.written &&
          other.role === reference.role;
        if (added.filter(same).length <= old.filter(same).length) continue;
        if (
          added.filter((r) => same(r) && isLike(r)).length <= old.filter((r) => same(r) && isLike(r)).length
        )
          continue;
        const now = later.filter(isLike);
        const [target] = now.map((r) => r.target);
        if (target === undefined || now.some((other) => describe(other.target) !== describe(target)))
          continue;
        let what: string | undefined;
        // What a file with conflict markers defines cannot be read.
        if (target === "missing") what = isWhole(family) ? whereTo(before, changer) : undefined;
        else if (target.kind === "symbol" && !commits.conflicts.has(target.decl.file.path)) {
          // Judged as merged: the other side may have had the same code, already adapted.
          const { decl } = target;
          what = now.map((one) => effect(before, decl, one, merged, path)).find(Boolean);
        }
        if (!what) continue;
        const entry = broken.get(id) ?? { before, what, places: new Set<string>(), uses: [] };
        entry.uses.push(reference);
        entry.places.add(reference.place ? `${path} (${reference.place})` : path);
        broken.set(id, entry);
      }
    }
  }
  for (const [id, { before, uses }] of broken) {
    if (await isDisproved(before, uses)) broken.delete(id);
  }
  return [...broken.values()].map(({ before, what, places }) => ({
    kind: "changed-dependency",
    path: before.file.path,
    symbol: before.symbol.name,
    detail: `${names.changer} ${what}. ${names.user} adds code using it in ${[...places].slice(0, 5).join(", ")}.`,
  }));
}

const describe = (target: Reference["target"]): string =>
  typeof target !== "object"
    ? `${target}`
    : target.kind === "module"
      ? key("module", target.id)
      : key(target.kind, idOf(target.decl));

function whereTo({ symbol }: Decl, changer: Side): string {
  const moved = [...changer.changes.values()].filter(
    ({ before, after }) => !before && after?.name === symbol.name && isSame(after.contract, symbol.contract),
  );
  return moved.length === 1 ? `moves it to ${moved[0]?.path}` : "removes or renames it";
}
