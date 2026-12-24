/**
 * Worktrees and snapshots. Workers can write to their worktree, so nothing in it is trusted here: the Git
 * directory is always named explicitly instead of being read from the worktree's `.git` file, and hooks,
 * file monitors and submodule status, which would run programs, are off.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, lstat, mkdtemp, realpath, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PasseurError } from "./errors.ts";
import { privateDirectory } from "./paths.ts";

const SAFE = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.ignoreSubmodules=dirty",
];
/** Larger files are not searched for conflict markers. */
const MAX_MARKED_BYTES = 50_000_000;
const FALLBACK_IDENTITY = { name: "Passeur", email: "passeur@localhost" };

type Result = Readonly<{ code: number; stdout: string; stderr: string }>;

function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  return {
    ...Object.fromEntries(inherited),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...extra,
  };
}

function run(cwd: string, args: readonly string[], env?: Record<string, string>): Promise<Result> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...SAFE, ...args],
      { cwd, env: environment(env), maxBuffer: 1 << 28 },
      (error, stdout, stderr) => {
        if (!error) resolve({ code: 0, stdout, stderr });
        else if (typeof error.code === "number") resolve({ code: error.code, stdout, stderr });
        else reject(new PasseurError("unavailable", `git ${args[0]}: ${error.message}`));
      },
    );
  });
}

export async function git(
  cwd: string,
  args: readonly string[],
  env?: Record<string, string>,
): Promise<string> {
  const result = await run(cwd, args, env);
  if (result.code !== 0) {
    const reason = result.stderr.trim().slice(-1_000) || `exit ${result.code}`;
    throw new PasseurError("unavailable", `git ${args.find((a) => !a.startsWith("-"))}: ${reason}`);
  }
  return result.stdout.replace(/\n$/, "");
}

const succeeds = async (cwd: string, args: readonly string[]) => (await run(cwd, args)).code === 0;
const splitZ = (text: string) => text.split("\0").filter(Boolean);

export type Repository = Readonly<{
  /** Canonical common directory: the identity shared by every worktree of the repository. */
  id: string;
  /** Root of the worktree the caller is in. */
  root: string;
  branch: string | null;
}>;

export async function openRepository(directory: string): Promise<Repository> {
  const { code, stdout } = await run(directory, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--show-toplevel",
  ]);
  const [common, root] = stdout.split("\n");
  if (code !== 0 || !common || !root) {
    throw new PasseurError("invalid", `${directory} is not inside a Git working tree`);
  }
  const head = await run(directory, ["symbolic-ref", "--quiet", "HEAD"]);
  return {
    id: await realpath(common),
    root: await realpath(root),
    branch: head.code === 0 ? head.stdout.trim() : null,
  };
}

export async function resolveCommit(repo: string, revision: string): Promise<string> {
  const { code, stdout } = await run(repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${revision}^{commit}`,
  ]);
  if (code !== 0) throw new PasseurError("invalid", `"${revision}" is not a commit in this repository`);
  return stdout.trim();
}

/** Returns the full name of an existing local branch. */
export async function resolveBranch(repo: string, name: string): Promise<string> {
  const ref = name.startsWith("refs/heads/") ? name : `refs/heads/${name}`;
  if (!(await succeeds(repo, ["show-ref", "--verify", "--quiet", ref]))) {
    throw new PasseurError("invalid", `"${name}" is not a local branch`);
  }
  return ref;
}

export async function refCommit(repo: string, ref: string): Promise<string | undefined> {
  const { code, stdout } = await run(repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return code === 0 ? stdout.trim() : undefined;
}

export async function hasUncommittedChanges(directory: string): Promise<boolean> {
  return (await git(directory, ["status", "--porcelain"])) !== "";
}

/** A short, stable directory name for a repository. */
export const repositoryKey = (repo: string): string =>
  createHash("sha256").update(repo).digest("hex").slice(0, 16);

export async function addWorktree(repo: string, path: string, branch: string, base: string): Promise<void> {
  privateDirectory(join(path, ".."));
  await git(repo, ["worktree", "add", "--quiet", "-b", branch, path, base]);
}

export const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The Git directory of a linked worktree, found from the repository rather than from the worktree. */
async function adminDirectory(repo: string, worktree: string): Promise<string> {
  const name = worktree.slice(worktree.lastIndexOf("/") + 1);
  const directory = join(repo, "worktrees", name);
  if (!(await exists(directory)) || !(await exists(worktree))) {
    throw new PasseurError("unavailable", `The worktree ${worktree} is missing`);
  }
  return directory;
}

async function identity(repo: string): Promise<Record<string, string>> {
  const [name, email] = await Promise.all(
    ["user.name", "user.email"].map(async (key) => (await run(repo, ["config", "--get", key])).stdout.trim()),
  );
  const author = name && email ? { name, email } : FALLBACK_IDENTITY;
  return {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
}

export type Snapshot = Readonly<{
  commit: string;
  /** Files the commit could not include: unreadable ones and nested repositories. */
  omitted: readonly string[];
  /** Files that still have conflict markers. */
  unresolved: readonly string[];
}>;

/** A merge into a worktree that left conflict markers in some files. */
export type Merge = Readonly<{ commit: string; paths: readonly string[] }>;

/** Those of a tree's files that have conflict markers. */
async function marked(repo: string, tree: string, paths: readonly string[]): Promise<string[]> {
  const texts = await readTexts(
    repo,
    paths.map((path) => `${tree}:${path}`),
    MAX_MARKED_BYTES,
  );
  return paths.filter((path) => /^(<{7}|>{7}) /m.test(texts.get(`${tree}:${path}`) ?? ""));
}

/**
 * Copies an index with its age, if there is one. Git reads files again that are as new as the index, since a change
 * of the same size could otherwise be missed. A newer copy would make it trust them.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  const stats = await stat(from).catch(() => undefined);
  if (!stats) return;
  await copyFile(from, to);
  const seconds = Math.floor(stats.mtimeMs / 1_000);
  await utimes(to, seconds, seconds);
}

/**
 * Commits everything in a directory except ignored files, using a private index. Neither the branch, the
 * index nor any file changes. Returns the current commit when there is nothing new.
 *
 * What `merge` brings in is only recorded as merged once no conflict marker is left. Until then Git still sees the
 * conflicts, so that nobody can merge the markers without noticing.
 */
async function snapshot(
  gitDirectory: string,
  workTree: string,
  message: string,
  merge?: Merge,
): Promise<Snapshot> {
  const scratch = await mkdtemp(join(tmpdir(), "passeur-index-"));
  try {
    const env = { GIT_DIR: gitDirectory, GIT_WORK_TREE: workTree, GIT_INDEX_FILE: join(scratch, "index") };
    const parent = await git(workTree, ["rev-parse", "HEAD"], env);
    // The worktree's own index knows which files are unchanged, which saves reading every one of them.
    await copyIndex(join(gitDirectory, "index"), env.GIT_INDEX_FILE);
    await git(workTree, ["read-tree", "--reset", parent], env);
    // Exits with 1 after adding everything it can; what it could not add is listed below.
    const added = await run(workTree, ["add", "--all", "--ignore-errors", "."], env);
    if (added.code > 1)
      throw new PasseurError("unavailable", `git add: ${added.stderr.trim().slice(-1_000)}`);
    const nested = splitZ(
      await git(workTree, ["diff-index", "--cached", "--raw", "-z", parent], env),
    ).flatMap((entry, index, all) => (/^:(?!160000)\d+ 160000 /.test(entry) ? [all[index + 1] ?? ""] : []));
    if (nested.length > 0) await git(workTree, ["update-index", "--force-remove", "--", ...nested], env);
    const missed = await git(
      workTree,
      ["ls-files", "-z", "--others", "--modified", "--exclude-standard"],
      env,
    );
    const omitted = [...new Set(splitZ(missed).map((path) => path.replace(/\/$/, "")))].sort();
    const tree = await git(workTree, ["write-tree"], env);
    const unresolved = merge ? await marked(gitDirectory, tree, merge.paths) : [];
    const parents = ["-p", parent];
    if (merge && unresolved.length === 0) {
      const isKnown = await succeeds(gitDirectory, ["merge-base", "--is-ancestor", merge.commit, parent]);
      if (!isKnown) parents.push("-p", merge.commit);
    }
    if (parents.length === 2 && tree === (await git(workTree, ["rev-parse", `${parent}^{tree}`], env)))
      return { commit: parent, omitted, unresolved };
    const author = { ...env, ...(await identity(gitDirectory)) };
    return {
      commit: await git(workTree, ["commit-tree", tree, ...parents, "-m", message], author),
      omitted,
      unresolved,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Snapshots a worker's files while it may still be running. */
export async function snapshotWorktree(
  repo: string,
  worktree: string,
  message: string,
  merge?: Merge,
): Promise<Snapshot> {
  return snapshot(await adminDirectory(repo, worktree), worktree, message, merge);
}

/**
 * Commits a stopped worker's files to the task branch. Commits the worker made itself are kept. The branch
 * is set even if the worker switched away from it, so the result is always there.
 */
export async function commitWorktree(
  repo: string,
  worktree: string,
  branch: string,
  message: string,
  merge?: Merge,
): Promise<Snapshot> {
  const directory = await adminDirectory(repo, worktree);
  const result = await snapshot(directory, worktree, message, merge);
  const env = { GIT_DIR: directory, GIT_WORK_TREE: worktree };
  const ref = `refs/heads/${branch}`;
  await git(worktree, ["update-ref", "--no-deref", "-m", "passeur: end of turn", ref, result.commit], env);
  await git(worktree, ["symbolic-ref", "HEAD", ref], env);
  await git(worktree, ["read-tree", "--reset", result.commit], env);
  return result;
}

/** Files in the worktree that `from` lacks and that `to` would replace. Git overwrites those it ignores. */
async function filesInTheWay(repo: string, worktree: string, from: string, to: string): Promise<string[]> {
  const known = new Set(await listPaths(repo, from));
  const wanted = (await listPaths(repo, to)).filter((path) => !known.has(path));
  const found = new Set<string>();
  for (const path of wanted) {
    const names = path.split("/");
    for (let length = 1; length <= names.length; length++) {
      const part = names.slice(0, length).join("/");
      if (known.has(part)) break;
      const stats = await lstat(join(worktree, part)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!stats) break;
      if (length === names.length || !stats.isDirectory()) found.add(part);
      if (!stats.isDirectory()) break;
    }
  }
  return [...found];
}

/** Changes the files of a stopped worktree, and its index, from one snapshot to another. Ignored files stay. */
export async function changeFiles(repo: string, worktree: string, from: string, to: string): Promise<void> {
  const env = { GIT_DIR: await adminDirectory(repo, worktree), GIT_WORK_TREE: worktree };
  await git(worktree, ["read-tree", "--reset", from], env);
  await run(worktree, ["update-index", "-q", "--refresh"], env); // exits with 1 if files differ
  await git(worktree, ["read-tree", "-m", "-u", from, to], env);
}

/**
 * Merges a commit into a stopped worktree. Conflicts are left in the files, for whoever works there to resolve;
 * they are to be passed as `merge` when its files are committed. Undefined if there was nothing to merge.
 *
 * Files change before anything says that they were merged. If this is interrupted, they look like the task's own.
 */
export async function mergeInto(
  repo: string,
  worktree: string,
  branch: string,
  commit: string,
  message: string,
): Promise<{ head: string; files: string[]; conflicts: string[] } | undefined> {
  const { commit: head } = await commitWorktree(repo, worktree, branch, `${message}\n\nLeft in the worktree`);
  if (await succeeds(repo, ["merge-base", "--is-ancestor", commit, head])) return undefined;
  const { tree, conflicts } = await mergeTrees(repo, head, commit);
  const editable = new Set(await marked(repo, tree, conflicts));
  const others = conflicts.filter((path) => !editable.has(path));
  if (others.length > 0) {
    const list = others.slice(0, 20).join(", ");
    throw new PasseurError("conflict", `it was deleted or moved on one side, or is not text: ${list}`);
  }
  const inTheWay = await filesInTheWay(repo, worktree, head, tree);
  if (inTheWay.length > 0) {
    const list = inTheWay.slice(0, 20).join(", ");
    throw new PasseurError(
      "conflict",
      `it would overwrite files in the worktree that are not in Git: ${list}`,
    );
  }
  await changeFiles(repo, worktree, head, tree);
  const files = (await changedFiles(repo, head, tree)).map(({ path }) => path);
  if (conflicts.length > 0) return { head, files, conflicts };
  const merged = await commitWorktree(repo, worktree, branch, message, { commit, paths: [] });
  return { head: merged.commit, files, conflicts };
}

/** Whether merging `commit` into `target` would change nothing, however it was integrated. */
export async function isIntegrated(repo: string, commit: string, target: string): Promise<boolean> {
  if (await succeeds(repo, ["merge-base", "--is-ancestor", commit, target])) return true;
  const { code, stdout } = await run(repo, ["merge-tree", "--write-tree", target, commit]);
  return code === 0 && stdout.trim() === (await git(repo, ["rev-parse", `${target}^{tree}`]));
}

export async function removeWorktree(
  repo: string,
  worktree: string,
  branch: string,
  head: string,
): Promise<void> {
  if (await exists(worktree)) await git(repo, ["worktree", "remove", "--force", worktree]);
  else await git(repo, ["worktree", "prune"]);
  const ref = `refs/heads/${branch}`;
  if (await refCommit(repo, ref)) await git(repo, ["update-ref", "-d", ref, head]);
}

export const treeOf = (repo: string, commit: string): Promise<string> =>
  git(repo, ["rev-parse", "--verify", `${commit}^{tree}`]);

/**
 * Puts a tree's files into a worktree of their own, which belongs to no branch, and makes that worktree if need be.
 * Whatever was in it goes, except that ignored files stay for the next build unless it is to be `pristine`.
 */
export async function checkOut(
  repo: string,
  worktree: string,
  tree: string,
  pristine: boolean,
): Promise<void> {
  const commit = await git(repo, ["commit-tree", tree, "-m", "Passeur check"], await identity(repo));
  if (!(await exists(worktree))) {
    privateDirectory(join(worktree, ".."));
    await git(repo, ["worktree", "add", "--quiet", "--detach", worktree, commit]);
    return;
  }
  const env = { GIT_DIR: await adminDirectory(repo, worktree), GIT_WORK_TREE: worktree };
  await git(worktree, ["update-ref", "--no-deref", "HEAD", commit], env);
  await git(worktree, ["read-tree", "--reset", "-u", commit], env);
  await git(worktree, ["clean", "-ffdq", ...(pristine ? ["-x"] : [])], env);
}

/** Removes such a worktree, if it exists. */
export async function removeCheckout(repo: string, worktree: string): Promise<void> {
  // Its own link to the repository is not trusted, so nothing in it decides what is removed.
  await rm(worktree, { recursive: true, force: true, maxRetries: 3 });
  await rm(join(repo, "worktrees", basename(worktree)), { recursive: true, force: true });
}

export const archiveRef = (id: string): string => `refs/passeur/archive/${id}`;

export async function archive(repo: string, id: string, head: string): Promise<void> {
  await git(repo, ["update-ref", archiveRef(id), head]);
}

export type FileChange = Readonly<{ path: string; added: number | null; removed: number | null }>;

/** Files changed between two commits. Counts are null for binary files. Renames appear as two entries. */
export async function changedFiles(repo: string, from: string, to: string): Promise<FileChange[]> {
  const text = await git(repo, ["diff-tree", "-r", "-z", "--numstat", "--no-renames", from, to]);
  return splitZ(text).map((entry) => {
    const [added = "", removed = "", ...path] = entry.split("\t");
    const count = (value: string) => (value === "-" ? null : Number(value));
    return { path: path.join("\t"), added: count(added), removed: count(removed) };
  });
}

/** Everything in a commit or tree, submodules and links included. */
async function listPaths(repo: string, tree: string): Promise<string[]> {
  return splitZ(await git(repo, ["ls-tree", "-r", "-z", "--name-only", tree]));
}

/** Regular files of a commit or tree. */
export async function listFiles(repo: string, tree: string): Promise<{ path: string; blob: string }[]> {
  return splitZ(await git(repo, ["ls-tree", "-r", "-z", tree])).flatMap((entry) => {
    const tab = entry.indexOf("\t");
    const [mode = "", , blob = ""] = entry.slice(0, tab).split(" ");
    return mode.startsWith("100") ? [{ path: entry.slice(tab + 1), blob }] : [];
  });
}

export async function countCommits(repo: string, from: string, to: string): Promise<number> {
  return Number(await git(repo, ["rev-list", "--count", `${from}..${to}`]));
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string | undefined> {
  const { code, stdout } = await run(repo, ["merge-base", a, b]);
  return code === 0 ? stdout.trim() : undefined;
}

/** The tree a merge of the two commits gives, and the paths Git could not merge in it. */
export async function mergeTrees(
  repo: string,
  a: string,
  b: string,
): Promise<{ tree: string; conflicts: string[] }> {
  const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b];
  const { code, stdout, stderr } = await run(repo, args);
  if (code !== 0 && code !== 1) throw new PasseurError("unavailable", `git merge-tree: ${stderr.trim()}`);
  const [tree = "", ...conflicts] = splitZ(stdout);
  return { tree, conflicts };
}

function catFile(repo: string, mode: string, specs: readonly string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const options = { cwd: repo, env: environment(), maxBuffer: 1 << 29, encoding: "buffer" as const };
    const child = execFile("git", [...SAFE, "cat-file", mode, "-z"], options, (error, stdout) => {
      if (error) reject(new PasseurError("unavailable", `git cat-file: ${error.message}`));
      else resolve(stdout);
    });
    child.stdin?.on("error", () => {}); // the exit status says what went wrong
    child.stdin?.end(specs.map((spec) => `${spec}\0`).join(""));
  });
}

/**
 * Reads files given as `commit:path`. An absent file reads as empty. A file that is binary or larger than
 * `limit` bytes is left out of the result.
 */
export async function readTexts(
  repo: string,
  specs: readonly string[],
  limit: number,
): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const wanted: string[] = [];
  const read = async (mode: "--batch-check" | "--batch", names: readonly string[]) => {
    if (names.length === 0) return;
    const output = await catFile(repo, mode, names);
    let position = 0;
    for (const spec of names) {
      const missing = Buffer.from(`${spec} missing\n`);
      if (output.subarray(position, position + missing.length).equals(missing)) {
        texts.set(spec, "");
        position += missing.length;
        continue;
      }
      const end = output.indexOf(10, position);
      const size = Number(output.toString("latin1", position, end).split(" ")[2]);
      if (end < 0 || !Number.isSafeInteger(size))
        throw new PasseurError("unavailable", "git cat-file: unexpected output");
      position = end + 1;
      if (mode === "--batch-check") {
        if (size <= limit) wanted.push(spec);
      } else {
        const content = output.subarray(position, position + size);
        if (!content.includes(0)) texts.set(spec, content.toString("utf8"));
        position += size + 1;
      }
    }
  };
  await read("--batch-check", specs);
  await read("--batch", wanted);
  return texts;
}

export async function gitVersion(): Promise<string> {
  return (await git("/", ["version"])).replace("git version ", "");
}
