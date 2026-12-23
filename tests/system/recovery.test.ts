import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findTaskProcesses, isAlive } from "../../src/processes.ts";
import { recover } from "../../src/runner.ts";
import { isolate, until } from "../support/passeur.ts";
import { sh } from "../support/repo.ts";

test("a killed runner is recovered once, with its agent stopped and its work kept", async (t) => {
  const { store, start, root } = await isolate(t);
  const id = await start("SH echo b > b.txt\nHANG");
  await until("the file", () => existsSync(join(store.get(id).worktree, "b.txt")));
  const runner = store.get(id).runner ?? "";
  process.kill(Number(runner.split(":")[1]), "SIGKILL");
  await until("the runner to die", () => !isAlive(runner));
  assert.ok((await findTaskProcesses(id)).length > 0);
  await Promise.all([recover(store), recover(store)]);
  const task = store.get(id);
  assert.equal(task.state, "lost");
  assert.equal(sh(root, "show", `${task.head}:b.txt`), "b");
  assert.deepEqual(await findTaskProcesses(id), []);
});

test("queued tasks wait for a slot, and a dead runner does not hold it", async (t) => {
  const { store, start, settled } = await isolate(t, { max_running: 1 });
  const first = await start("HANG");
  await until("the first task", () => store.get(first).state === "running");
  const second = await start("SAY second");
  const third = await start("SAY third");
  await until("the third runner", () => store.get(third).runner);
  assert.equal(store.get(second).state, "queued");
  store.requestCancel(second);
  assert.match((await settled(second)).message ?? "", /before it started/);
  process.kill(Number(store.get(first).runner?.split(":")[1]), "SIGKILL");
  assert.equal((await settled(third)).state, "done");
  assert.equal(store.get(first).state, "lost");
});
