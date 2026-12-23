/**
 * Repository checks shared by the Git hooks and hosted CI.
 *
 *   staged               commit stage: format, lint and content scan of the index
 *   message <file>       commit stage: conventional commit subject
 *   push                 push stage: whole-tree format/lint, types and tests
 *   range <base> <head>  merge stage: subjects and content scan of every proposed commit
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MAX_BLOB_BYTES = 1_000_000;
/** Vendored grammars are large, and a test compares them with their recorded sums. */
const LARGE = /^grammars\/tree-sitter-[a-z]+\.wasm$/;
const SUBJECT = /^(feat|fix|docs|test|refactor|perf|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: \S.{0,99}$/;
const SECRETS: readonly [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["API key", /\bsk-[A-Za-z0-9_-]{32,}\b/],
];

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 }).trimEnd();
const lines = (text: string) => (text ? text.split("\n") : []);

function run(command: string, ...args: string[]): boolean {
  return spawnSync(command, args, { stdio: "inherit" }).status === 0;
}

/** `treeish` is "" for the index or a commit id. */
function scan(treeish: string, paths: string[]): string[] {
  const problems: string[] = [];
  for (const path of paths) {
    const blob = execFileSync("git", ["cat-file", "blob", `${treeish}:${path}`], { maxBuffer: 1 << 28 });
    const where = treeish ? `${treeish.slice(0, 9)}:${path}` : path;
    if (blob.length > MAX_BLOB_BYTES && !LARGE.test(path))
      problems.push(`${where}: ${blob.length} bytes exceeds ${MAX_BLOB_BYTES}`);
    const text = blob.toString("latin1");
    for (const [name, pattern] of SECRETS)
      if (pattern.test(text)) problems.push(`${where}: looks like a ${name}`);
  }
  return problems;
}

const checkSubject = (subject: string): string[] =>
  SUBJECT.test(subject) ? [] : [`not a conventional commit subject: "${subject}"`];

function report(problems: string[]): boolean {
  for (const problem of problems) console.error(`✖ ${problem}`);
  return problems.length === 0;
}

function hooksNotice(): void {
  if (process.env.CI) return;
  const path = spawnSync("git", ["config", "core.hooksPath"], { encoding: "utf8" }).stdout.trim();
  if (path !== ".githooks") console.error("note: Git hooks are not installed; run `npm run setup`");
}

const [mode, ...args] = process.argv.slice(2);
hooksNotice();
let ok: boolean;
if (mode === "staged") {
  const paths = lines(git("diff", "--cached", "--name-only", "--diff-filter=ACMR"));
  ok = report(scan("", paths));
  ok = run("npx", "biome", "check", "--staged", "--no-errors-on-unmatched") && ok;
} else if (mode === "message" && args[0]) {
  const subject = readFileSync(args[0], "utf8").split("\n", 1)[0] ?? "";
  ok = /^(Merge|fixup!|squash!) /.test(subject) || report(checkSubject(subject));
} else if (mode === "push") {
  if (git("status", "--porcelain")) console.error("note: the working tree differs from the pushed commit");
  ok = run("npm", "run", "--silent", "check") && run("npm", "test", "--silent");
} else if (mode === "range" && args[0] && args[1]) {
  const problems: string[] = [];
  for (const commit of lines(git("rev-list", "--no-merges", `${args[0]}..${args[1]}`))) {
    problems.push(...checkSubject(git("log", "-1", "--format=%s", commit)));
    const changed = git(
      "diff-tree",
      "-r",
      "--root",
      "--no-commit-id",
      "--name-only",
      "--diff-filter=ACMR",
      commit,
    );
    problems.push(...scan(commit, lines(changed)));
  }
  ok = report(problems);
} else {
  console.error("usage: check.ts staged | message <file> | push | range <base> <head>");
  ok = false;
}
process.exitCode = ok ? 0 : 1;
