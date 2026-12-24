import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { result, wait } from "../../src/operations.ts";
import { startRunner } from "../../src/runner.ts";
import { checked } from "../support/checks.ts";
import { commit, sh } from "../support/repo.ts";
import { skip } from "../support/sandbox.ts";

/** Fails if there are more than two parts. Git sees nothing wrong with that. */
const LIMIT = "cat parts/*; test $(ls parts | wc -l) -le 2";

test("work that passes alone and fails merged is a warning, until it is mended", { skip }, async (t) => {
  const { root, store, start, settled, warnings, assertClean, repository } = await checked(t, LIMIT);
  const first = await start("SH echo 2 > parts/two");
  assert.match((await settled(first)).check_note ?? "", /^`cat .*` passes merged into main \(\w{10}\)\.$/);
  const { cursor } = await wait(store, { directory: root, after: 0, timeoutMs: 0 });
  const second = await start("SH echo 3 > parts/three\nECHO");
  const task = await settled(second);
  assert.equal(task.state, "done");
  assert.match(JSON.parse(task.message ?? "").prompt, /checked with `cat parts/);
  assert.match(
    task.check_note ?? "",
    /passes merged into main .* It fails once merged with "Test task"\. See/,
  );
  const woken = await wait(store, { directory: repository.root, after: cursor, timeoutMs: 0 });
  assert.equal(woken.warnings.length, 1);
  assert.equal(woken.warnings[0]?.kind, "broken-merge");
  assert.ok(!("path" in (woken.warnings[0] ?? {})));
  assert.match(
    woken.warnings[0]?.detail ?? "",
    /each pass .*, but merged they fail it: it exited with code 1\.\n\n1\n3\n2$/,
  );
  assertClean(second);

  // Once the first is merged, the same shows against the branch.
  sh(root, "merge", "--quiet", "--ff-only", store.get(first).branch);
  await result(store, second);
  assert.deepEqual(new Set(warnings(second).map(({ b }) => b)).has("refs/heads/main"), true);

  store.requeue(second, "SH rm parts/one", true);
  await startRunner(second);
  assert.match((await settled(second)).check_note ?? "", /passes merged into main/);
  assert.deepEqual(warnings(second), []);
});

test("a check that fails without a merge is no warning", { skip }, async (t) => {
  const { root, start, settled, warnings, assertClean } = await checked(t, LIMIT);
  const other = await start("SH echo 2 > parts/two");
  await settled(other);
  const alone = await start("SH echo 2 > parts/two; echo 3 > parts/three");
  assert.match(
    (await settled(alone)).check_note ?? "",
    /^`cat .*` fails on this work: it exited with code 1\.\n\n1\n3\n2$/,
  );
  assert.deepEqual(
    warnings(alone).filter(({ kind }) => kind === "broken-merge"),
    [],
  );

  commit(root, { "parts/a": "a\n", "parts/b": "b\n" });
  const late = await start("SH echo 4 > other");
  assert.match(
    (await settled(late)).check_note ?? "",
    /fails on this work, and on main \(\w+\) as well: it exited/,
  );
  assert.deepEqual(warnings(late), []);
  assertClean(late);
});

test("work is not blamed for what the target already fails", { skip }, async (t) => {
  const { root, start, settled, warnings } = await checked(t, LIMIT);
  const id = await start("SH sleep 1; echo 2 > other");
  commit(root, { "parts/a": "a\n", "parts/b": "b\n" });
  assert.match((await settled(id)).check_note ?? "", /already fails on main .*cannot judge/);
  assert.deepEqual(warnings(id), []);
});

test("a failure that does not repeat is no warning", { skip }, async (t) => {
  const { home, start, settled, warnings, configure } = await checked(t, "true");
  const runs = join(home, "runs");
  // Fails only the first time that it sees both parts.
  configure(`! test -e parts/two || ! test -e parts/three || ! mkdir '${runs}'`);
  await settled(await start("SH echo 2 > parts/two"));
  const id = await start("SH echo 3 > parts/three");
  assert.match((await settled(id)).check_note ?? "", /nothing reliable about merging with "Test task"/);
  assert.ok(existsSync(runs));
  assert.deepEqual(warnings(id), []);
});

test("a check that needs what is gone since is no warning", { skip }, async (t) => {
  const { home, start, settled, warnings, configure } = await checked(t, "true");
  const service = join(home, "service");
  writeFileSync(service, "");
  // The service goes away while the two are checked together.
  configure(`if test -e parts/two && test -e parts/three; then rm -f '${service}'; fi; test -e '${service}'`);
  await settled(await start("SH echo 2 > parts/two"));
  const id = await start("SH echo 3 > parts/three");
  assert.match((await settled(id)).check_note ?? "", /nothing reliable/);
  assert.deepEqual(warnings(id), []);
});
