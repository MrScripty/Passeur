import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startRunner } from "../../src/runner.ts";
import { isolate } from "../support/passeur.ts";
import { sh } from "../support/repo.ts";

test("work is committed whether or not the agent committed it", async (t) => {
  const { store, start, settled, root } = await isolate(t);
  const id = await start("SH echo two > a.txt; git commit -qam own; echo b > b.txt\nSAY {not json");
  const task = await settled(id);
  assert.equal(task.state, "done");
  assert.equal(task.message, "{not json");
  assert.equal(sh(root, "show", `${task.head}:b.txt`), "b");
  assert.equal(sh(root, "log", "--format=%s", `main..${task.branch}`), "Test task\nown");
  assert.ok(store.get(id).session);
});

test("a follow-up continues the same session and builds on the branch", async (t) => {
  const { store, start, settled } = await isolate(t);
  const id = await start("SH echo b > b.txt\nSAY Which name?");
  const first = await settled(id);
  store.requeue(id, "ECHO");
  await startRunner(id);
  const second = await settled(id);
  const received = JSON.parse(second.message ?? "");
  assert.equal(received.session, first.session);
  assert.equal(received.prompt, "ECHO");
  assert.equal(second.turn, 2);
  assert.equal(second.head, first.head);
});

test("failures keep the work and say why", async (t) => {
  const { start, settled, root } = await isolate(t);
  const ids = await Promise.all([
    start("SH echo b > b.txt\nFAIL usage limit"),
    start("SH echo c > b.txt\nDIE"),
  ]);
  const [failed, died] = await Promise.all(ids.map(settled));
  assert.equal(failed?.state, "failed");
  assert.match(failed?.message ?? "", /usage limit/);
  assert.equal(sh(root, "show", `${failed?.head}:b.txt`), "b");
  assert.equal(died?.state, "failed");
  assert.match(died?.message ?? "", /exited with code 3 without finishing.*fake agent died/s);
  assert.equal(sh(root, "show", `${died?.head}:b.txt`), "c");
});

test("an agent that cannot start is reported", async (t) => {
  const { start, settled } = await isolate(t, {
    agents: { fake: { type: "codex", program: "/nonexistent" } },
  });
  const task = await settled(await start("SAY hi"));
  assert.equal(task.state, "failed");
  assert.match(task.message ?? "", /could not start.*ENOENT/);
});

test("the agent does not see the caller's other environment variables", async (t) => {
  const { store, start, settled } = await isolate(t);
  process.env.PASSEUR_TEST_SECRET = "hunter2";
  const id = await start("SH env > env.txt\nSAY ok");
  await settled(id);
  const seen = readFileSync(join(store.get(id).worktree, "env.txt"), "utf8");
  assert.doesNotMatch(seen, /hunter2/);
  assert.match(seen, new RegExp(`PASSEUR_TASK=${id}`));
});
