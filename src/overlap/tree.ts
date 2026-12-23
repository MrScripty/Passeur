/** The source files of one Git tree, read when they are needed. */
import * as git from "../git.ts";
import { type Language, languageOf } from "./languages.ts";
import { type Analysis, analyse } from "./symbols.ts";
import { leaves, loadGrammar, type Node } from "./syntax.ts";

const MAX_FILE_BYTES = 3_000_000;
const MAX_TOTAL_BYTES = 80_000_000;
/** Files that say how modules are found. */
const MANIFEST = /(^|\/)(go\.mod|Cargo\.toml|package\.json|[jt]sconfig[^/]*\.json)$/;

export type SourceFile = Analysis &
  Readonly<{
    path: string;
    language: Language;
    /** Leaves by their text, in the order they are written. */
    written: ReadonlyMap<string, readonly Node[]>;
  }>;

/** Contents shared by the trees of one comparison, by blob. */
export class Blobs {
  readonly texts = new Map<string, string>();
  readonly files = new Map<string, SourceFile>();
  readonly other = new Map<string, unknown>();
  bytes = 0;
}

export class Tree {
  readonly #blobs: Blobs;
  /** Blob of each path. */
  readonly #paths: ReadonlyMap<string, string>;
  readonly #remembered = new Map<string, unknown>();

  private constructor(paths: ReadonlyMap<string, string>, blobs: Blobs) {
    this.#paths = paths;
    this.#blobs = blobs;
  }

  /** Reads every file of the language families, so that everything after this can be synchronous. */
  static async open(repo: string, id: string, families: ReadonlySet<string>, blobs: Blobs): Promise<Tree> {
    const paths = new Map<string, string>();
    const grammars = new Set<string>();
    for (const { path, blob } of await git.listFiles(repo, id)) {
      const language = languageOf(path);
      if (language && families.has(language.family)) grammars.add(language.grammar);
      else if (!MANIFEST.test(path)) continue;
      paths.set(path, blob);
    }
    await Promise.all([...grammars].map(loadGrammar));
    const wanted = [...new Set(paths.values())].filter((blob) => !blobs.texts.has(blob));
    for (const [blob, text] of await git.readTexts(repo, wanted, MAX_FILE_BYTES)) {
      blobs.bytes += text.length;
      if (blobs.bytes > MAX_TOTAL_BYTES)
        throw new Error("the repository has too much source to follow imports");
      blobs.texts.set(blob, text);
    }
    return new Tree(paths, blobs);
  }

  has(path: string): boolean {
    return this.#paths.has(path);
  }

  paths(): Iterable<string> {
    return this.#paths.keys();
  }

  blob(path: string): string | undefined {
    return this.#paths.get(path);
  }

  text(path: string): string | undefined {
    const blob = this.#paths.get(path);
    return blob === undefined ? undefined : this.#blobs.texts.get(blob);
  }

  /** Whether every file of a family could be read. If not, what is not found may still be there. */
  isWhole(family: string): boolean {
    return this.remember(`whole ${family}`, () =>
      [...this.paths()].every((path) => languageOf(path)?.family !== family || this.text(path) !== undefined),
    );
  }

  /** Keeps something computed from the whole tree. */
  remember<T>(name: string, compute: () => T): T {
    if (!this.#remembered.has(name)) this.#remembered.set(name, compute());
    return this.#remembered.get(name) as T;
  }

  /** Keeps something computed from a blob, for every tree of the comparison. */
  shared<T>(name: string, compute: () => T): T {
    const { other } = this.#blobs;
    if (!other.has(name)) other.set(name, compute());
    return other.get(name) as T;
  }

  file(path: string): SourceFile | undefined {
    const id = `${this.#paths.get(path)}:${path}`;
    const known = this.#blobs.files.get(id);
    if (known) return known;
    const [text, language] = [this.text(path), languageOf(path)];
    if (text === undefined || !language) return undefined;
    const analysis = analyse(text, language);
    const written = new Map<string, Node[]>();
    for (const leaf of leaves(analysis.root)) {
      const same = written.get(leaf.text);
      if (same) same.push(leaf);
      else written.set(leaf.text, [leaf]);
    }
    const file = { ...analysis, path, language, written };
    this.#blobs.files.set(id, file);
    return file;
  }
}

/** Resolves `.` and `..`. Undefined if it leads out of the repository. */
export function joinPath(...parts: string[]): string | undefined {
  const result: string[] = [];
  for (const part of parts.join("/").split("/")) {
    if (part === "..") {
      if (result.pop() === undefined) return undefined;
    } else if (part && part !== ".") result.push(part);
  }
  return result.join("/");
}

export const directoryOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
