import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { paths } from "../../src/paths.ts";
import { findTaskProcesses } from "../../src/processes.ts";
import { startRunner } from "../../src/runner.ts";
import { FAKE_AGENT, isolate, until } from "../support/passeur.ts";
import { commit, sh } from "../support/repo.ts";
import { skip } from "../support/sandbox.ts";

/** Points Passeur at a setup command for the test's repository. */
function configure(root: string, setup: string, more: object = {}): void {
  const agents = { fake: { type: "codex", program: FAKE_AGENT } };
  const repositories = { [root]: { setup, ...more } };
  writeFileSync(paths.config(), JSON.stringify({ stop_grace_seconds: 1, agents, repositories }));
}

test("a new worktree is set up once, before the agent starts", { skip }, async (t) => {
  const { root, store, start, settled } = await isolate(t);
  commit(root, { ".gitignore": "deps\n" });
  configure(root, "echo installed >> deps");
  const id = await start("SH cp deps seen.txt\nECHO");
  const first = await settled(id);
  assert.equal(sh(root, "show", `${first.head}:seen.txt`), "installed");
  assert.match(JSON.parse(first.message ?? "").prompt, /set up with `echo installed >> deps`/);
  assert.equal(sh(root, "diff", "--name-only", first.base, first.head ?? ""), "seen.txt");
  store.requeue(id, "SH cp deps seen.txt");
  await startRunner(id);
  assert.equal(sh(root, "show", `${(await settled(id)).head}:seen.txt`), "installed");
});

test("setup writes only where it may and leaves no process", { skip }, async (t) => {
  const { root, home, start, settled } = await isolate(t);
  commit(root, { ".gitignore": "out\n" });
  const outside = join(homedir(), `passeur-setup-${process.pid}`);
  process.env.PASSEUR_TEST_SECRET = "hunter2";
  configure(root, `sleep 300 & touch '${outside}' 2> out; git config a.b c 2>> out; env >> out`);
  const id = await start("SAY ok");
  const { worktree, state, message } = await settled(id);
  assert.deepEqual([state, message], ["done", "ok"]);
  assert.ok(!existsSync(outside));
  const out = readFileSync(join(worktree, "out"), "utf8");
  assert.match(out, /Read-only file system/);
  assert.doesNotMatch(out, /hunter2/);
  assert.match(out, /^CI=true$/m);
  assert.equal(sh(root, "config", "--default", "unset", "a.b"), "unset");
  assert.deepEqual(await findTaskProcesses(id), []);
  assert.ok(existsSync(home));
});

test("a failing setup is reported, and the task can go on once it is mended", { skip }, async (t) => {
  const { root, store, start, settled } = await isolate(t);
  configure(root, "echo no such package >&2; exit 7");
  const id = await start("ECHO original request");
  const failed = await settled(id);
  assert.equal(failed.state, "failed");
  assert.match(
    failed.message ?? "",
    /not started.*`echo no such.*` exited with code 7\.\n\nno such package/s,
  );
  assert.equal(failed.head, failed.base);
  configure(root, "true");
  store.requeue(id, "Setup is mended.");
  await startRunner(id);
  const { state, message } = await settled(id);
  assert.equal(state, "done");
  assert.match(JSON.parse(message ?? "").prompt, /ECHO original request\n\nSetup is mended\./);
});

test("what setup leaves is not taken for the agent's work", { skip }, async (t) => {
  const { root, start, settled } = await isolate(t);
  configure(root, "echo two > a.txt; echo new > lock; mkdir .venv; echo x > .venv/x");
  const { state, message, head, base, worktree } = await settled(await start("SAY never"));
  assert.equal(state, "failed");
  assert.match(message ?? "", /changed files that would be committed: \.venv\/x, a\.txt, lock\./);
  assert.equal(head, base);
  assert.equal(readFileSync(join(worktree, "a.txt"), "utf8"), "one\n");
  assert.ok(!existsSync(join(worktree, "lock")));
});

test("setup ends when it is cancelled or takes too long", { skip }, async (t) => {
  const { root, store, start, settled } = await isolate(t);
  configure(root, "sleep 300");
  const cancelled = await start("SAY never");
  await until("setup", async () => (await findTaskProcesses(cancelled)).length > 1);
  store.requestCancel(cancelled);
  assert.deepEqual((await settled(cancelled)).state, "cancelled");
  configure(root, "echo waiting; sleep 300", { max_minutes: 0.01 });
  const late = await settled(await start("SAY never"));
  assert.equal(late.state, "failed");
  assert.match(late.message ?? "", /did not end within 0\.01 minutes\.\n\nwaiting/);
  assert.deepEqual(await findTaskProcesses(late.id), []);
});
