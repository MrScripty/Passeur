import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mergeTrees } from "../../src/git.ts";
import { paths } from "../../src/paths.ts";
import { startRunner } from "../../src/runner.ts";
import { connect } from "../support/client.ts";
import { FAKE_AGENT, isolate } from "../support/passeur.ts";
import { commit, sh } from "../support/repo.ts";
import { skip } from "../support/sandbox.ts";

const LINES = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";

test("a task goes on from what has been merged since", async (t) => {
  const { root, settled, track } = await isolate(t);
  commit(root, { "both.txt": LINES });
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { task_id } = await call("submit", { title: "Mine", prompt: "SH sed -i s/1/mine/ both.txt" });
  track(task_id);
  await settled(task_id);
  const main = commit(root, { "both.txt": LINES.replace("9", "theirs"), "new.txt": "new\n" });

  await call("respond", {
    task_id,
    message: "SH cp both.txt new.txt seen/ || mkdir seen && cp both.txt new.txt seen/\nECHO",
    update: true,
  });
  await settled(task_id);
  const result = await call("result", { task_id });
  assert.equal(result.state, "done", result.message);
  const { prompt } = JSON.parse(result.message);
  assert.match(
    prompt,
    /^main has been merged into your worktree since your last turn\. It changed both\.txt, new\.txt\.\n\nSH cp/,
  );
  assert.equal(sh(root, "show", `${result.head}:seen/new.txt`), "new");
  assert.equal(
    sh(root, "show", `${result.head}:both.txt`),
    LINES.replace("1", "mine").replace("9", "theirs").trim(),
  );
  // What came from the target is not the task's own work.
  assert.equal(result.base, main);
  assert.deepEqual(
    result.files.map((file: { path: string }) => file.path),
    ["both.txt", "seen/both.txt", "seen/new.txt"],
  );
  sh(root, "merge", "--quiet", "--ff-only", result.branch);
  assert.equal((await call("finalize", { task_id, disposition: "integrated" })).state, "closed");
});

test("the agent resolves conflicts, and markers it leaves cannot be merged unnoticed", async (t) => {
  const { root, store, start, settled, repository } = await isolate(t);
  const id = await start("SH echo mine > a.txt; echo b > b.txt");
  const { branch } = await settled(id);
  const main = commit(root, { "a.txt": "theirs\n", "new.txt": "new\n" });
  store.requeue(id, "ECHO", true);
  await startRunner(id);
  const left = await settled(id);
  const { prompt } = JSON.parse((left.message ?? "").split("\n\n")[0] ?? "");
  assert.match(prompt, /^main is being merged .* could not merge these files: a\.txt\..*\n\nECHO$/s);
  assert.match(left.message ?? "", /Conflict markers are left in a\.txt\./);
  assert.match(sh(root, "show", `${branch}:a.txt`), /^<<<<<<< .*\nmine\n=======\ntheirs\n>>>>>>> /);
  assert.deepEqual((await mergeTrees(repository.id, "main", branch)).conflicts, ["a.txt"]);
  assert.ok(store.overlaps(repository.id).some(({ kind, path }) => kind === "conflict" && path === "a.txt"));

  store.requeue(id, "SH echo mine and theirs > a.txt\nECHO");
  await startRunner(id);
  const done = await settled(id);
  assert.match(JSON.parse(done.message ?? "").prompt, /^main is being merged/);
  assert.deepEqual([done.merging, done.base], [null, main]);
  assert.deepEqual(store.overlaps(repository.id), []);
  assert.equal(sh(root, "diff", "--name-only", "main", branch), "a.txt\nb.txt");
  sh(root, "merge", "--quiet", "--ff-only", branch);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "mine and theirs\n");
});

test("a merge that editing cannot finish is refused and changes nothing", async (t) => {
  const { root, store, start, settled } = await isolate(t);
  const id = await start("SH echo mine > a.txt");
  const before = await settled(id);
  commit(root, { "a.txt": null, "new.txt": "new\n" });
  store.requeue(id, "ECHO", true);
  await startRunner(id);
  const refused = await settled(id);
  assert.equal(refused.state, "failed");
  assert.match(refused.message ?? "", /not started.*deleted or moved on one side, or is not text: a\.txt/s);
  assert.equal(refused.head, before.head);
  assert.ok(!existsSync(join(refused.worktree, "new.txt")));
  store.requeue(id, "ECHO");
  await startRunner(id);
  assert.equal((await settled(id)).state, "done");
});

test("files that Git ignores are not overwritten by the target's", async (t) => {
  const { root, store, start, settled } = await isolate(t);
  commit(root, { ".gitignore": "local.txt\ncache\n" });
  const id = await start("SH echo precious > local.txt; echo old > cache; echo b > b.txt");
  const { head, worktree } = await settled(id);
  commit(root, { ".gitignore": "", "local.txt": "theirs\n", "cache/x.txt": "x\n" });
  store.requeue(id, "ECHO", true);
  await startRunner(id);
  const refused = await settled(id);
  assert.equal(refused.state, "failed");
  assert.match(refused.message ?? "", /not in Git: cache, local\.txt\./);
  assert.equal(refused.head, head);
  assert.equal(readFileSync(join(worktree, "local.txt"), "utf8"), "precious\n");
});

test("the worktree is set up again for what was merged", { skip }, async (t) => {
  const { root, store, start, settled } = await isolate(t);
  commit(root, { ".gitignore": "deps\n", "wanted.txt": "one\n" });
  const agents = { fake: { type: "codex", program: FAKE_AGENT } };
  const repositories = { [root]: { setup: "cp wanted.txt deps" } };
  writeFileSync(paths.config(), JSON.stringify({ stop_grace_seconds: 1, agents, repositories }));
  const id = await start("SAY ok");
  await settled(id);
  commit(root, { "wanted.txt": "two\n" });
  store.requeue(id, "SH cp deps seen.txt", true);
  await startRunner(id);
  assert.equal(sh(root, "show", `${(await settled(id)).head}:seen.txt`), "two");
});

test("a task without a target, or a review, has nothing to bring in", async (t) => {
  const { root, settled, track } = await isolate(t);
  sh(root, "checkout", "--quiet", "--detach");
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { task_id } = await call("submit", { title: "x", prompt: "SAY hi" });
  track(task_id);
  await settled(task_id);
  await assert.rejects(
    call("respond", { task_id, message: "ECHO", update: true }),
    /invalid: .* no target branch/,
  );
  const review = await call("submit", { title: "x", prompt: "SAY hi", mode: "review" });
  track(review.task_id);
  await settled(review.task_id);
  const again = { task_id: review.task_id, message: "ECHO", update: true };
  await assert.rejects(call("respond", again), /invalid: .* is a review/);
});
