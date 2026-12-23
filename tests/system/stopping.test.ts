import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findTaskProcesses } from "../../src/processes.ts";
import { isolate, until } from "../support/passeur.ts";
import { sh } from "../support/repo.ts";

test("nothing the agent started survives the turn", async (t) => {
  const { start, settled } = await isolate(t);
  const [background, lingering] = await Promise.all([
    start(
      "BG sleep 300\nBG env -i bash -c 'trap \"\" TERM; while :; do sleep 1; done'\nSH echo b > b.txt\nSAY ok",
    ),
    start("SAY ok\nLINGER"),
  ]);
  assert.equal((await settled(lingering)).state, "done");
  assert.equal((await settled(background)).state, "done");
  assert.deepEqual(await findTaskProcesses(lingering), []);
  assert.deepEqual(await findTaskProcesses(background), []);
});

test("cancelling stops the agent and keeps its work", async (t) => {
  const { store, start, settled, root } = await isolate(t);
  const id = await start("SH echo b > b.txt\nBG sleep 300\nHANG");
  await until("the file", () => existsSync(join(store.get(id).worktree, "b.txt")));
  assert.ok(store.requestCancel(id));
  const task = await settled(id);
  assert.equal(task.state, "cancelled");
  assert.equal(sh(root, "show", `${task.head}:b.txt`), "b");
  assert.deepEqual(await findTaskProcesses(id), []);
});
