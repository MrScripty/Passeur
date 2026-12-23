/**
 * Compares two lines of work by commit. Git finds the textual conflicts; syntax finds the changes that
 * merge cleanly but do not fit together.
 */
import { setImmediate } from "node:timers/promises";
import * as git from "../git.ts";
import type { OverlapFinding } from "../store.ts";
import { brokenUses, type Change, key, type Side } from "./broken.ts";
import { type Language, languageOf } from "./languages.ts";
import { type FileSymbol, readFacts } from "./symbols.ts";
import { Blobs } from "./tree.ts";

const MAX_FILES = 400;
const MAX_FILE_BYTES = 3_000_000;
const MAX_FINDINGS = 50;
const CACHED_SIDES = 40;
/** Prose that merges cleanly needs no warning. */
const PROSE = /\.(md|mdx|rst|txt)$/i;

export type Comparison = Readonly<{ findings: OverlapFinding[]; note: string | null }>;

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
  const mentions = new Map<string, string[]>();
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
      const [old, now] = [before.symbols.get(name), after.symbols.get(name)];
      const change = { path, family: language.family, before: old, after: now };
      const asksSame = JSON.stringify(old?.needs) === JSON.stringify(now?.needs);
      if (!isSame(old, now) || !asksSame) changes.set(key(path, name), change);
    }
    for (const [name, count] of after.mentions) {
      if (count <= (before.mentions.get(name) ?? 0)) continue;
      const id = key(language.family, name);
      mentions.set(id, [...(mentions.get(id) ?? []), path]);
    }
  }
  return { files: new Set(changed.map((file) => file.path)), changes, mentions, unread };
}

/** Whether two sides that both changed a symbol changed the same definition of it, if it has several. */
function meet({ before, after }: Change, other: FileSymbol | undefined): boolean {
  if (!before || before.parts.length < 2) return true;
  const kept = (side: FileSymbol | undefined, part: string) => side?.parts.includes(part) ?? false;
  return before.parts.some((part) => !kept(after, part) && !kept(other, part));
}

export async function compare(
  repo: string,
  a: Readonly<{ commit: string; name: string }>,
  b: Readonly<{ commit: string; name: string }>,
): Promise<Comparison> {
  const base = await git.mergeBase(repo, a.commit, b.commit);
  if (!base) return { findings: [], note: `${a.name} and ${b.name} have no common history` };
  if (base === a.commit || base === b.commit) return { findings: [], note: null };
  const [left, right, { tree, conflicts }] = await Promise.all([
    sideOf(repo, base, a.commit),
    sideOf(repo, base, b.commit),
    git.mergeTrees(repo, a.commit, b.commit),
  ]);

  const shared = new Map<string, string[]>();
  for (const [id, { path, before, after }] of left.changes) {
    const other = right.changes.get(id);
    if (!other || isSame(after, other.after) || isSame(before, after) || isSame(before, other.after))
      continue;
    if (!meet({ path, before, after, family: other.family }, other.after)) continue;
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
  const notes: string[] = [];
  const blobs = new Blobs();
  const commits = { base, merged: tree, conflicts: conflicting };
  try {
    findings.push(
      ...(await brokenUses(
        repo,
        { ...commits, tip: b.commit, changer: a.commit },
        left,
        right,
        { changer: a.name, user: b.name },
        blobs,
      )),
      ...(await brokenUses(
        repo,
        { ...commits, tip: a.commit, changer: b.commit },
        right,
        left,
        { changer: b.name, user: a.name },
        blobs,
      )),
    );
  } catch (error) {
    notes.push(`changed dependencies were not checked: ${(error as Error).message}`);
  }
  for (const path of left.files) {
    const compared = languageOf(path) && !left.unread.has(path) && !right.unread.has(path);
    if (compared || !right.files.has(path) || conflicting.has(path) || PROSE.test(path)) continue;
    const detail = `${a.name} and ${b.name} both change this file. Its contents were not compared further.`;
    findings.push({ kind: "same-file", path, symbol: null, detail });
  }

  notes.push(...[...left.unread, ...right.unread].slice(0, 3).map(([path, reason]) => `${path}: ${reason}`));
  if (findings.length > MAX_FINDINGS)
    notes.push(`${findings.length - MAX_FINDINGS} more findings are not listed`);
  return { findings: findings.slice(0, MAX_FINDINGS), note: notes.join("; ") || null };
}
