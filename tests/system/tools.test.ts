import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { connect } from "../support/client.ts";
import { isolate } from "../support/passeur.ts";
import { sh, write } from "../support/repo.ts";

test("a task goes from request to merged branch", async (t) => {
  const { root, track } = await isolate(t);
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "cancel",
    "finalize",
    "respond",
    "result",
    "submit",
    "wait",
  ]);

  const task = await call("submit", { title: "Add b", prompt: "SH echo b > b.txt\nSAY Shall I add c?" });
  track(task.task_id);
  let news = await call("wait", { after: task.cursor });
  assert.deepEqual([news.finished[0].state, news.finished[0].message], ["done", "Shall I add c?"]);
  await call("respond", { task_id: task.task_id, message: "SH echo c > c.txt\nSAY Added." });
  news = await call("wait", { after: news.cursor });
  assert.equal(news.finished[0].turn, 2);

  const result = await call("result", { task_id: task.task_id });
  assert.deepEqual(result.files, [
    { path: "b.txt", added: 1, removed: 0 },
    { path: "c.txt", added: 1, removed: 0 },
  ]);
  assert.deepEqual([result.commits, result.target], [2, "main"]);

  const finalize = { task_id: task.task_id, disposition: "integrated" };
  await assert.rejects(call("finalize", finalize), /conflict: main does not contain all of/);
  assert.ok(existsSync(result.worktree));
  sh(root, "merge", "--quiet", "--squash", result.branch);
  sh(root, "commit", "--quiet", "-m", "Add b and c");
  assert.equal((await call("finalize", finalize)).state, "closed");
  assert.ok(!existsSync(result.worktree));
  assert.equal(sh(root, "branch", "--list", "passeur/*"), "");
  await call("finalize", finalize); // repeating is harmless
  const empty = await call("wait", {});
  assert.deepEqual([empty.finished, empty.active], [[], []]);
});

test("a task outlives the session that submitted it", async (t) => {
  const { root, settled, track } = await isolate(t);
  const first = await connect(root);
  const task = await first.call("submit", { title: "Slow", prompt: "SH sleep 1; echo b > b.txt\nSAY ok" });
  track(task.task_id);
  await first.client.close();
  assert.equal((await settled(task.task_id)).state, "done");
  const second = await connect(root);
  t.after(() => second.client.close());
  assert.equal((await second.call("wait")).finished[0].task_id, task.task_id);
});

test("unmerged work, later edits and files Git cannot keep are never lost", async (t) => {
  const { root, settled, track } = await isolate(t);
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { task_id } = await call("submit", {
    title: "Try",
    prompt: "SH git init -q nested; echo b > b.txt\nSAY ok",
  });
  track(task_id);
  const { worktree, message } = await settled(task_id);
  assert.match(message ?? "", /Not committed.*nested/);
  write(worktree, { "later.txt": "later\n" });
  await assert.rejects(call("finalize", { task_id, disposition: "archived" }), /cannot keep.*nested/);
  assert.ok(existsSync(worktree));
  sh(worktree, "clean", "-ffdq", "nested");
  const { archive } = await call("finalize", { task_id, disposition: "archived" });
  assert.equal(sh(root, "show", `${archive}:b.txt`), "b");
  assert.equal(sh(root, "show", `${archive}:later.txt`), "later");
});

test("cancel returns once the agent has stopped", async (t) => {
  const { root, track } = await isolate(t);
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { task_id } = await call("submit", { title: "Endless", prompt: "HANG" });
  track(task_id);
  await assert.rejects(call("respond", { task_id, message: "more" }), /conflict: .* is still/);
  await assert.rejects(call("finalize", { task_id, disposition: "archived" }), /conflict: .* is still/);
  assert.equal((await call("cancel", { task_id })).state, "cancelled");
  assert.equal((await call("cancel", { task_id })).state, "cancelled");
});

test("bad requests are explained", async (t) => {
  const { root, home } = await isolate(t);
  write(root, { "a.txt": "edited\n" });
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const request = { title: "x", prompt: "SAY hi" };
  await assert.rejects(call("submit", { ...request, directory: home }), /invalid: .* not inside a Git/);
  await assert.rejects(call("submit", { ...request, agent: "nobody" }), /invalid: No agent "nobody"/);
  await assert.rejects(call("submit", { ...request, base: "nowhere" }), /invalid: "nowhere" is not a commit/);
  await assert.rejects(call("submit", { ...request, extra: 1 }), /extra/);
  await assert.rejects(call("result", { task_id: crypto.randomUUID() }), /invalid: No task/);
  assert.equal(sh(root, "worktree", "list").split("\n").length, 1);
});

test("a delegated agent cannot delegate", async (t) => {
  const { root } = await isolate(t);
  process.env.PASSEUR_TASK = "outer";
  const { client, call } = await connect(root);
  t.after(() => client.close());
  await assert.rejects(call("submit", { title: "x", prompt: "SAY hi" }), /conflict: A delegated agent/);
});
