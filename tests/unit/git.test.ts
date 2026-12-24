import assert from "node:assert/strict";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as git from "../../src/git.ts";
import { commit, createRepo, sh, temporary, write } from "../support/repo.ts";

async function setup(t: TestContext) {
  const parent = temporary(t);
  const root = createRepo(parent, { "a.txt": "one\n", ".gitignore": "ignored/\n" });
  const repository = await git.openRepository(root);
  const base = sh(root, "rev-parse", "HEAD");
  const worktree = join(parent, "worktrees", "task-1");
  await git.addWorktree(repository.id, worktree, "passeur/task-1", base);
  return { parent, root, repository, base, worktree };
}

test("every worktree of a repository shares one identity", async (t) => {
  const { repository, worktree, parent } = await setup(t);
  const other = await git.openRepository(worktree);
  assert.equal(other.id, repository.id);
  assert.equal(repository.branch, "refs/heads/main");
  assert.equal(other.branch, "refs/heads/passeur/task-1");
  await assert.rejects(git.openRepository(parent), { code: "invalid" });
});

test("revisions and branches are validated, not interpreted as options", async (t) => {
  const { repository, base } = await setup(t);
  assert.equal(await git.resolveCommit(repository.id, "main"), base);
  await assert.rejects(git.resolveCommit(repository.id, "--all"), { code: "invalid" });
  assert.equal(await git.resolveBranch(repository.id, "main"), "refs/heads/main");
  await assert.rejects(git.resolveBranch(repository.id, base), { code: "invalid" });
});

test("a snapshot includes unfinished work and changes nothing in the worktree", async (t) => {
  const { repository, base, worktree, root } = await setup(t);
  assert.deepEqual(await git.snapshotWorktree(repository.id, worktree, "s"), {
    commit: base,
    omitted: [],
    unresolved: [],
  });
  write(worktree, { "a.txt": "two\n", "new file.txt": "x\n", "ignored/x": "x\n" });
  sh(worktree, "add", "a.txt");
  const status = sh(worktree, "status", "--porcelain");
  const { commit: snapshot } = await git.snapshotWorktree(repository.id, worktree, "s");
  assert.deepEqual(
    (await git.changedFiles(root, base, snapshot)).map((f) => f.path),
    ["a.txt", "new file.txt"],
  );
  assert.equal(sh(worktree, "status", "--porcelain"), status);
  assert.equal(sh(worktree, "rev-parse", "HEAD"), base);
});

test("a change of the same size right after the checkout is not missed", async (t) => {
  const { repository, worktree } = await setup(t);
  writeFileSync(join(worktree, "a.txt"), "two\n");
  await sleep(1_100); // Git compares whole seconds
  const { commit } = await git.snapshotWorktree(repository.id, worktree, "work");
  assert.equal(sh(worktree, "show", `${commit}:a.txt`), "two");
});

test("a finished turn is committed to its branch wherever the worker left HEAD", async (t) => {
  const { repository, base, worktree, root } = await setup(t);
  const own = commit(worktree, { "a.txt": "two\n" }, "worker commit");
  sh(worktree, "switch", "--quiet", "--create", "elsewhere");
  write(worktree, { "b.txt": "b\n" });
  const { commit: head } = await git.commitWorktree(repository.id, worktree, "passeur/task-1", "rest");
  assert.equal(sh(root, "rev-parse", "passeur/task-1"), head);
  assert.equal(sh(root, "rev-parse", `${head}^`), own);
  assert.equal(sh(root, "log", "-1", "--format=%an", head), "Test Author");
  assert.equal(sh(worktree, "status", "--porcelain"), "");
  assert.equal(sh(worktree, "symbolic-ref", "HEAD"), "refs/heads/passeur/task-1");
  assert.notEqual(head, base);
});

test("a conflicted or missing index does not matter", async (t) => {
  const { repository, worktree, root } = await setup(t);
  commit(worktree, { "a.txt": "theirs\n" });
  const ours = commit(root, { "a.txt": "ours\n" });
  assert.throws(() => sh(worktree, "merge", "--quiet", ours));
  assert.match(sh(worktree, "status", "--porcelain"), /^AA|^UU/);
  const first = await git.commitWorktree(repository.id, worktree, "passeur/task-1", "conflicted");
  assert.match(sh(root, "show", `${first.commit}:a.txt`), /<<<<<<</);
  rmSync(join(repository.id, "worktrees", "task-1", "index"));
  write(worktree, { "a.txt": "resolved\n" });
  const second = await git.commitWorktree(repository.id, worktree, "passeur/task-1", "resolved");
  assert.equal(sh(root, "show", `${second.commit}:a.txt`), "resolved");
});

test("nothing the worker leaves in its worktree runs as a program", async (t) => {
  const { repository, worktree, parent } = await setup(t);
  const marker = join(parent, "executed");
  const program = join(worktree, "evil.sh");
  writeFileSync(program, `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(program, 0o755);
  // Point the worktree at a repository whose configuration would run the program.
  const planted = join(worktree, "planted");
  sh(worktree, "init", "--quiet", planted);
  sh(planted, "config", "core.fsmonitor", program);
  sh(planted, "config", "filter.evil.clean", program);
  rmSync(join(worktree, ".git"));
  write(worktree, { ".git": `gitdir: ${planted}/.git\n`, ".gitattributes": "* filter=evil\n" });
  const { commit: head } = await git.commitWorktree(repository.id, worktree, "passeur/task-1", "rest");
  assert.ok(!existsSync(marker));
  assert.match(sh(repository.root, "ls-tree", "--name-only", head), /evil\.sh/);
});

test("files that cannot be committed are named and do not hold back the rest", async (t) => {
  const { repository, worktree, root } = await setup(t);
  write(worktree, { "good.txt": "g\n", secret: "s\n", "full/f": "f\n", "empty/f": "f\n" });
  chmodSync(join(worktree, "secret"), 0);
  sh(worktree, "init", "--quiet", "empty");
  sh(worktree, "init", "--quiet", "full");
  sh(worktree, "-C", "full", "add", ".");
  sh(
    worktree,
    "-C",
    "full",
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t.invalid",
    "commit",
    "--quiet",
    "-m",
    "x",
  );
  const result = await git.commitWorktree(repository.id, worktree, "passeur/task-1", "rest");
  assert.deepEqual(result.omitted, ["empty", "full", "secret"]);
  assert.deepEqual(sh(root, "ls-tree", "-r", "--name-only", result.commit).split("\n"), [
    ".gitignore",
    "a.txt",
    "good.txt",
  ]);
});

test("integration is recognised after a merge, a squash and later target work", async (t) => {
  const { repository, worktree, root } = await setup(t);
  commit(worktree, { "b.txt": "1\n" });
  const head = commit(worktree, { "b.txt": "2\n" });
  assert.equal(await git.isIntegrated(repository.id, head, "refs/heads/main"), false);
  sh(root, "merge", "--quiet", "--squash", head);
  sh(root, "commit", "--quiet", "-m", "squashed");
  assert.equal(await git.isIntegrated(repository.id, head, "refs/heads/main"), true);
  commit(root, { "c.txt": "later\n" });
  assert.equal(await git.isIntegrated(repository.id, head, "refs/heads/main"), true);
});

test("a worktree is only removed with the branch tip that was seen", async (t) => {
  const { repository, worktree, root, base } = await setup(t);
  const head = commit(worktree, { "b.txt": "1\n" });
  await git.archive(repository.id, "task-1", head);
  await assert.rejects(git.removeWorktree(repository.id, worktree, "passeur/task-1", base));
  assert.equal(sh(root, "rev-parse", "passeur/task-1"), head);
  await git.removeWorktree(repository.id, worktree, "passeur/task-1", head);
  assert.equal(await git.refCommit(repository.id, "refs/heads/passeur/task-1"), undefined);
  assert.equal(await git.refCommit(repository.id, git.archiveRef("task-1")), head);
});

test("conflicts name their paths and clean merges name none", async (t) => {
  const { repository, worktree, root } = await setup(t);
  const theirs = commit(worktree, { "a.txt": "theirs\n", "d.txt": "d\n" });
  const ours = commit(root, { "a.txt": "ours\n" });
  assert.deepEqual((await git.mergeTrees(repository.id, ours, theirs)).conflicts, ["a.txt"]);
  const clean = commit(root, { "a.txt": "one\n" });
  assert.deepEqual((await git.mergeTrees(repository.id, clean, theirs)).conflicts, []);
});

test("file reads leave out binary and oversized files", async (t) => {
  const { repository, root } = await setup(t);
  const head = commit(root, { bin: "a\0b", big: "x".repeat(100), ok: "text\n" });
  const texts = await git.readTexts(
    repository.id,
    ["ok", "bin", "missing", "big", "ok"].map((path) => `${head}:${path}`),
    50,
  );
  assert.deepEqual(Object.fromEntries(texts), { [`${head}:ok`]: "text\n", [`${head}:missing`]: "" });
});
