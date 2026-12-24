import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findTaskProcesses, isAlive } from "../../src/processes.ts";
import { recover } from "../../src/runner.ts";
import { checked } from "../support/checks.ts";
import { until } from "../support/passeur.ts";
import { sh } from "../support/repo.ts";
import { skip } from "../support/sandbox.ts";

test("a check is confined, starts from committed files and is set up", { skip }, async (t) => {
  const outside = join(homedir(), `passeur-check-${process.pid}`);
  const check = `cat built; test ! -e ignored-by-agent; ! touch '${outside}'; ! git config a.b c; git rev-parse HEAD; git status --short; false`;
  const { root, start, settled, configure, assertClean } = await checked(t, check, {
    setup: "echo ready > built",
  });
  // A worker can point its worktree at a repository of its own.
  const id = await start("SH echo 2 > parts/two; echo stale > built; rm .git; mkdir .git");
  const { check_note } = await settled(id);
  assert.match(check_note ?? "", /ready\n.*Read-only file system.*\n[0-9a-f]{40}$/s);
  assert.ok(!existsSync(outside));
  assert.equal(sh(root, "config", "--default", "unset", "a.b"), "unset");

  configure("true", { setup: "test ! -e parts/three" });
  const other = await start("SH echo 3 > parts/three");
  const unknown = await settled(other);
  assert.equal(unknown.state, "done");
  assert.match(unknown.check_note ?? "", /`true` was not run to its end: setup with .* exited with code 1/);
  assertClean(other);
});

test("only finished work that changed something is checked", { skip }, async (t) => {
  const { start, settled } = await checked(t, "false");
  assert.equal((await settled(await start("SAY What do you mean?"))).check_note, null);
  assert.equal((await settled(await start("SH echo x > parts/x", { mode: "review" }))).check_note, null);
  assert.equal((await settled(await start("SH echo x > parts/x\nFAIL broken"))).check_note, null);
});

test("stopping a check leaves the finished work done", { skip }, async (t) => {
  const { store, start, settled, assertClean, configure } = await checked(t, "sleep 300 & sleep 300");
  const checking = (id: string) =>
    until("the check", async () => store.get(id).ended && (await findTaskProcesses(id)).length > 2);
  const cancelled = await start("SH echo 2 > parts/two\nSAY finished");
  await checking(cancelled);
  store.requestCancel(cancelled);
  const task = await settled(cancelled);
  assert.deepEqual([task.state, task.message], ["done", "finished"]);
  assert.match(task.check_note ?? "", /not run to its end: it was cancelled/);

  const killed = await start("SH echo 3 > parts/three\nSAY finished");
  await checking(killed);
  const runner = store.get(killed).runner ?? "";
  process.kill(Number(runner.split(":")[1]), "SIGKILL");
  await until("the runner to die", () => !isAlive(runner));
  await recover(store);
  const { state, message, check_note } = store.get(killed);
  assert.deepEqual([state, message, check_note], ["done", "finished", "The check was interrupted."]);
  assert.deepEqual(await findTaskProcesses(killed), []);

  configure("echo slow; sleep 300", { max_minutes: 0.01 });
  const slow = await settled(await start("SH echo 4 > parts/four"));
  assert.match(slow.check_note ?? "", /did not end within 0\.01 minutes/);
  assertClean(slow.id);
});
