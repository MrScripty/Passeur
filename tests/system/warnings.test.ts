import assert from "node:assert/strict";
import { test } from "node:test";
import { connect } from "../support/client.ts";
import { isolate } from "../support/passeur.ts";
import { commit, sh } from "../support/repo.ts";

const BASE = {
  "area.js": "export function area(w) {\n  return w * w;\n}\n",
  "app.js": "import './area.js';\n",
};
const CHANGE = `SH sed -i 's/area(w)/area(w, h)/; s/w \\* w/w * h/' area.js`;
const USE = "SH echo 'export const room = () => area(3);' >> app.js";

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
    ["changed-dependency", "area.js", "area"],
  );
  assert.match(
    news.warnings[0].detail,
    /"Add height" changes it: `.*area\(w\)` → `.*area\(w, h\)`\. "Add room" adds/,
  );
  assert.equal(news.active.length, 2);
  assert.equal(store.get(one.task_id).state, "running");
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
  commit(root, { "area.js": "export function area(w, h) {\n  return w * h;\n}\n" });
  const [warning] = (await call("result", { task_id })).warnings;
  assert.deepEqual(
    [warning.kind, warning.symbol, warning.between[1]],
    ["changed-dependency", "area", "main"],
  );
  await call("finalize", { task_id, disposition: "archived" });
  assert.equal(sh(root, "branch", "--list", "passeur/*"), "");
});
