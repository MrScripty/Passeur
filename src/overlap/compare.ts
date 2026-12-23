/**
 * Compares two lines of work by commit. Git finds the textual conflicts; syntax finds the changes that
 * merge cleanly but do not fit together.
 */
import { setImmediate } from "node:timers/promises";
import * as git from "../git.ts";
import type { OverlapFinding } from "../store.ts";
import { type Language, languageOf } from "./languages.ts";
import { type FileFacts, type FileSymbol, readFacts } from "./symbols.ts";

const MAX_FILES = 400;
const MAX_FILE_BYTES = 1_000_000;
const MAX_FINDINGS = 50;
const CACHED_SIDES = 40;
/** Prose that merges cleanly needs no warning. */
const PROSE = /\.(md|mdx|rst|txt)$/i;

type Change = Readonly<{
  path: string;
  language: Language;
  before: FileSymbol | undefined;
  after: FileSymbol | undefined;
}>;
type Use = Readonly<{ path: string; symbol: string; facts: FileFacts; words: string }>;

/** What one side changed since the common ancestor. */
type Side = Readonly<{
  files: ReadonlySet<string>;
  /** By path and symbol name. */
  changes: ReadonlyMap<string, Change>;
  /** Names used more than before, by language family and name. */
  newUses: ReadonlyMap<string, readonly Use[]>;
  /** Files whose symbols were not compared, and why. */
  unread: ReadonlyMap<string, string>;
}>;

export type Comparison = Readonly<{ findings: OverlapFinding[]; note: string | null }>;

const key = (...parts: string[]) => parts.join("\0");
const isSame = (a: FileSymbol | undefined, b: FileSymbol | undefined) =>
  a?.signature === b?.signature && a?.body === b?.body;

const sides = new Map<string, Promise<Side>>();

/** Commits never change, so a side is computed once. */
function sideOf(repo: string, base: string, tip: string): Promise<Side> {
  const id = key(repo, base, tip);
  const side = sides.get(id) ?? computeSide(repo, base, tip);
  sides.delete(id);
  sides.set(id, side);
  side.catch(() => sides.delete(id));
  for (const oldest of sides.keys()) {
    if (sides.size <= CACHED_SIDES) break;
    sides.delete(oldest);
  }
  return side;
}

async function computeSide(repo: string, base: string, tip: string): Promise<Side> {
  const changed = await git.changedFiles(repo, base, tip);
  const changes = new Map<string, Change>();
  const newUses = new Map<string, Use[]>();
  const unread = new Map<string, string>();
  const readable: [string, Language][] = [];
  for (const { path, added } of changed) {
    const language = languageOf(path);
    if (!language || added === null) continue;
    if (readable.length < MAX_FILES) readable.push([path, language]);
    else unread.set(path, `more than ${MAX_FILES} source files changed`);
  }
  const texts = await git.readTexts(
    repo,
    readable.flatMap(([path]) => [`${base}:${path}`, `${tip}:${path}`]),
    MAX_FILE_BYTES,
  );
  for (const [path, language] of readable) {
    await setImmediate(); // parsing is synchronous; let the runner attend to its agent
    const [oldText, newText] = [texts.get(`${base}:${path}`), texts.get(`${tip}:${path}`)];
    if (oldText === undefined || newText === undefined) {
      unread.set(path, `not text, or larger than ${MAX_FILE_BYTES} bytes`);
      continue;
    }
    const [before, after] = [await readFacts(oldText, language), await readFacts(newText, language)];
    for (const name of new Set([...before.symbols.keys(), ...after.symbols.keys()])) {
      const change = { path, language, before: before.symbols.get(name), after: after.symbols.get(name) };
      if (!isSame(change.before, change.after)) changes.set(key(path, name), change);
    }
    const words = newText.toLowerCase().replaceAll("_", "");
    for (const [name, counts] of after.uses) {
      const old = before.uses.get(name);
      const sum = (values: Iterable<number> = []) => [...values].reduce((total, value) => total + value, 0);
      if (sum(counts.values()) <= sum(old?.values())) continue;
      const symbol = [...counts].find(([where, count]) => count > (old?.get(where) ?? 0))?.[0] ?? "";
      const id = key(language.family, name);
      newUses.set(id, [...(newUses.get(id) ?? []), { path, symbol, facts: after, words }]);
    }
  }
  return { files: new Set(changed.map((file) => file.path)), changes, newUses, unread };
}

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

const directory = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** Whether the language lets code in `user` use a symbol defined in another file. */
function isVisible({ path, language, before }: Change, user: string): boolean {
  const header = before?.signature.split(/[({=]/, 1)[0] ?? "";
  if (/\bprivate\b/.test(header)) return false;
  switch (language.family) {
    case "rust": {
      const signature = before?.signature ?? "";
      if (/^(pub (?!\()|macro_rules)/.test(signature)) return true;
      if (signature.startsWith("pub"))
        return user.startsWith(path.slice(0, Math.max(0, path.lastIndexOf("src/"))));
      const inTrait = signature.endsWith(";") || before?.name.includes(" for ");
      return inTrait || user.startsWith(directory(path)); // otherwise private to its module and those inside it
    }
    case "go":
      return /^\p{Lu}/u.test(before?.short ?? "") || directory(user) === directory(path);
    case "cpp":
      return !/^static\b/.test(header) || before?.owner !== undefined;
    default:
      return true;
  }
}

/** Changes by `changer` to what other code relies on, where `user` has added code relying on it. */
function brokenUses(changer: Side, user: Side, changerName: string, userName: string): OverlapFinding[] {
  const findings: OverlapFinding[] = [];
  for (const [id, change] of changer.changes) {
    const { path, language, before, after } = change;
    if (!before || before.signature === after?.signature || user.changes.has(id)) continue;
    const uses = (user.newUses.get(key(language.family, before.short)) ?? []).filter((use) => {
      if (use.path === path) return true;
      if (!isVisible(change, use.path)) return false;
      // Names are matched without resolving imports, so require some sign that this is the symbol meant.
      if (before.owner) return use.words.includes(before.owner.toLowerCase().replaceAll("_", ""));
      const shadowed = use.facts.locals.has(before.short) || use.facts.symbols.has(before.short);
      return !shadowed;
    });
    if (uses.length === 0) continue;
    const moved = [...changer.changes.values()].find(
      (change) =>
        !change.before && change.after?.name === before.name && change.language.family === language.family,
    );
    const what = after
      ? `changes it: ${difference(before.signature, after.signature)}`
      : moved
        ? `moves it to ${moved.path}`
        : "removes or renames it";
    const places = uses.map((use) => (use.symbol ? `${use.path} (${use.symbol})` : use.path));
    const where = [...new Set(places)].slice(0, 5).join(", ");
    findings.push({
      kind: "changed-dependency",
      path,
      symbol: before.name,
      detail: `${changerName} ${what}. ${userName} adds code using that name in ${where}.`,
    });
  }
  return findings;
}

export async function compare(
  repo: string,
  a: Readonly<{ commit: string; name: string }>,
  b: Readonly<{ commit: string; name: string }>,
): Promise<Comparison> {
  const base = await git.mergeBase(repo, a.commit, b.commit);
  if (!base) return { findings: [], note: `${a.name} and ${b.name} have no common history` };
  if (base === a.commit || base === b.commit) return { findings: [], note: null };
  const [left, right, conflicts] = await Promise.all([
    sideOf(repo, base, a.commit),
    sideOf(repo, base, b.commit),
    git.mergeConflicts(repo, a.commit, b.commit),
  ]);

  const shared = new Map<string, string[]>();
  for (const [id, { path, before, after }] of left.changes) {
    const other = right.changes.get(id);
    if (!other || isSame(after, other.after)) continue;
    shared.set(path, [...(shared.get(path) ?? []), (after ?? before ?? other.after)?.name ?? ""]);
  }
  const findings: OverlapFinding[] = conflicts.map((path) => {
    const names = shared.get(path) ?? [];
    const detail = names.length > 0 ? ` Both change ${names.slice(0, 10).join(", ")}.` : "";
    return {
      kind: "conflict",
      path,
      symbol: null,
      detail: `Git cannot merge ${a.name} and ${b.name}.${detail}`,
    };
  });
  const conflicting = new Set(conflicts);
  for (const [path, names] of shared) {
    if (conflicting.has(path)) continue;
    for (const symbol of names) {
      const detail = `${a.name} and ${b.name} both change it. Git merges the text, but not necessarily the meaning.`;
      findings.push({ kind: "same-symbol", path, symbol, detail });
    }
  }
  findings.push(...brokenUses(left, right, a.name, b.name), ...brokenUses(right, left, b.name, a.name));
  for (const path of left.files) {
    const compared = languageOf(path) && !left.unread.has(path) && !right.unread.has(path);
    if (compared || !right.files.has(path) || conflicting.has(path) || PROSE.test(path)) continue;
    const detail = `${a.name} and ${b.name} both change this file. Its contents were not compared further.`;
    findings.push({ kind: "same-file", path, symbol: null, detail });
  }

  const notes = [...left.unread, ...right.unread].slice(0, 3).map(([path, reason]) => `${path}: ${reason}`);
  if (findings.length > MAX_FINDINGS)
    notes.push(`${findings.length - MAX_FINDINGS} more findings are not listed`);
  return { findings: findings.slice(0, MAX_FINDINGS), note: notes.join("; ") || null };
}
