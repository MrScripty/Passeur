import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { VERSION } from "../../src/version.ts";
import { connect } from "../support/client.ts";
import { isolate } from "../support/passeur.ts";
import { commit } from "../support/repo.ts";

let prefix = "";
before(() => {
  prefix = mkdtempSync(join(tmpdir(), "passeur package "));
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", prefix], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  const flags = ["--global", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund"];
  execFileSync("npm", ["install", ...flags, join(prefix, packed.filename)], { stdio: "ignore" });
});
after(() => rmSync(prefix, { recursive: true, force: true }));

test("the installed command runs", () => {
  const out = execFileSync(join(prefix, "bin/passeur"), ["--version"], { encoding: "utf8" });
  assert.equal(out.trim(), VERSION);
});

test("the installed server completes a task and finds collisions", async (t) => {
  const { root, track } = await isolate(t);
  commit(root, { "x.py": "def size():\n    return 1\n", "y.py": "" });
  const { client, call } = await connect(root, [join(prefix, "bin/passeur")]);
  t.after(() => client.close());
  const tasks = [];
  for (const prompt of [
    "SH echo 'def size(a): return a' > x.py",
    "SH printf 'from x import size\\nsize()\\n' > y.py",
  ]) {
    const task = await call("submit", { title: "Task", prompt });
    track(task.task_id);
    tasks.push(task.task_id);
  }
  for (let news = await call("wait"); news.active.length > 0; )
    news = await call("wait", { after: news.cursor });
  const { state, warnings } = await call("result", { task_id: tasks[0] });
  assert.equal(state, "done");
  assert.deepEqual([warnings[0].kind, warnings[0].symbol], ["changed-dependency", "size"]);
});
