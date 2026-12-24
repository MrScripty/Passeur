import assert from "node:assert/strict";
import { test } from "node:test";
import { connect } from "../support/client.ts";
import { isolate } from "../support/passeur.ts";
import { commit, sh } from "../support/repo.ts";

const BASE = {
  "area.ts": "export function area(w: number) {\n  return w * w;\n}\n",
  "app.ts": "import { area } from './area';\n",
};
const CHANGE = `SH sed -i 's/area(w: number)/area(w: number, h: number)/; s/w \\* w/w * h/' area.ts`;
const USE = "SH echo 'export const room = () => area(3);' >> app.ts";

test("running tasks are warned about while there is time to act", async (t) => {
  const { root, track, store } = await isolate(t, { overlap_seconds: 1 });
  commit(root, BASE);
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const one = await call("submit", { title: "Add height", prompt: `${CHANGE}\nHANG` });
  const two = await call("submit", { title: "Add room", prompt: `${USE}\nHANG` });
  track(one.task_id);
  track(two.task_id);
  const news = await call("wait", { after: two.cursor });
  assert.deepEqual(
    [news.warnings[0].kind, news.warnings[0].path, news.warnings[0].symbol],
    ["changed-dependency", "area.ts", "area"],
  );
  assert.match(
    news.warnings[0].detail,
    /"Add height" changes it: `.*area\(w: number\)` → `.*area\(w: number, h: number\)`\. "Add room" adds/,
  );
  assert.equal(news.active.length, 2);
  assert.equal(store.get(one.task_id).state, "running");
});

test("changes that merge cleanly wake no one but are in the result", async (t) => {
  const { root, track, settled } = await isolate(t);
  commit(root, {
    "long.ts": `export function f() {\n${"  g();\n".repeat(20)}}\n`,
    "notes.cfg": "\n".repeat(20),
  });
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const ids: string[] = [];
  for (const line of [2, 19]) {
    const prompt = `SH sed -i '${line}s/$/ h${line}();/' long.ts notes.cfg`;
    const { task_id } = await call("submit", { title: `Line ${line}`, prompt });
    track(task_id);
    await settled(task_id);
    ids.push(task_id);
  }
  assert.deepEqual((await call("wait")).warnings, []);
  const { warnings, shared_changes } = await call("result", { task_id: ids[0] });
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    shared_changes.map(({ kind, path, symbol }: Record<string, string>) => [kind, path, symbol]),
    [
      ["same-symbol", "long.ts", "f"],
      ["same-file", "notes.cfg", undefined],
    ],
  );
});

test("a finished task is compared with where its target is now", async (t) => {
  const { root, track, settled } = await isolate(t);
  commit(root, BASE);
  const { client, call } = await connect(root);
  t.after(() => client.close());
  const { task_id } = await call("submit", { title: "Add room", prompt: USE });
  track(task_id);
  await settled(task_id);
  assert.deepEqual((await call("result", { task_id })).warnings, []);
  commit(root, { "area.ts": "export function area(w: number, h: number) {\n  return w * h;\n}\n" });
  const [warning] = (await call("result", { task_id })).warnings;
  assert.deepEqual(
    [warning.kind, warning.symbol, warning.between[1]],
    ["changed-dependency", "area", "main"],
  );
  await call("finalize", { task_id, disposition: "archived" });
  assert.equal(sh(root, "branch", "--list", "passeur/*"), "");
});
