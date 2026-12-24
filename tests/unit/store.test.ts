import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { type NewTask, Store } from "../../src/store.ts";
import { temporary } from "../support/repo.ts";

function open(t: TestContext, path = join(temporary(t), "state", "passeur.db")) {
  const store = new Store(path);
  t.after(() => store.close());
  return { store, path };
}

const task = (id: string): NewTask => ({
  id,
  repo: "/repo",
  title: id,
  mode: "implement",
  agent: "fake",
  base: "b0",
  target: "refs/heads/main",
  branch: `passeur/${id}`,
  worktree: `/w/${id}`,
  prompt: "do it",
});

function queued(store: Store, id: string): void {
  store.create(task(id));
  assert.ok(store.setRunner(id, `runner-${id}`));
}

test("tasks survive reopening and the file is private", (t) => {
  const { store, path } = open(t);
  const created = store.create(task("a"));
  assert.deepEqual(open(t, path).store.get("a"), created);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a database from another schema is refused and left alone", (t) => {
  const { path } = open(t);
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version = 99");
  assert.throws(() => new Store(path), { code: "unsupported" });
  assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 99);
  raw.close();
});

test("a database of the first version is brought up to date with its tasks", (t) => {
  const { store, path } = open(t);
  store.create(task("a"));
  const raw = new DatabaseSync(path);
  raw.exec(`ALTER TABLE tasks DROP COLUMN prepared; ALTER TABLE tasks DROP COLUMN wants_update;
    ALTER TABLE tasks DROP COLUMN merging; ALTER TABLE tasks DROP COLUMN ended;
    ALTER TABLE tasks DROP COLUMN check_note; DROP TABLE checks; PRAGMA user_version = 1`);
  raw.close();
  const { store: later } = open(t, path);
  assert.deepEqual(
    [later.get("a").prompt, later.get("a").prepared, later.get("a").merging],
    ["do it", 0, null],
  );
  assert.deepEqual(open(t, path).store.get("a"), later.get("a"));
});

test("a task that never got a session keeps its request", (t) => {
  const { store } = open(t);
  queued(store, "a");
  store.claim("a", "runner-a", 1);
  store.settle("a", "runner-a", "failed", "no");
  assert.equal(store.requeue("a", "again").prompt, "do it\n\nagain");
  store.setRunner("a", "r2");
  store.progress("a", "r2", { session: "s" });
  store.settle("a", "r2", "done", "ok");
  assert.equal(store.requeue("a", "more").prompt, "more");
});

test("the queue is first come first served within the limit", (t) => {
  const { store } = open(t);
  for (const id of ["a", "b", "c"]) queued(store, id);
  assert.equal(store.claim("b", "runner-b", 1), false);
  assert.equal(store.claim("a", "runner-a", 1), true);
  assert.equal(store.claim("b", "runner-b", 1), false);
  assert.equal(store.claim("b", "runner-b", 2), true);
  assert.ok(store.settle("a", "runner-a", "done", "ok", "h1"));
  assert.equal(store.claim("c", "runner-c", 2), true);
});

test("a cancelled task does not hold up the queue", (t) => {
  const { store } = open(t);
  for (const id of ["a", "b"]) queued(store, id);
  assert.ok(store.requestCancel("a"));
  assert.equal(store.claim("b", "runner-b", 1), true);
});

test("only the owning runner can change a task, and it settles once", (t) => {
  const { store } = open(t);
  queued(store, "a");
  assert.equal(store.claim("a", "someone-else", 1), false);
  assert.ok(store.claim("a", "runner-a", 1));
  assert.equal(store.progress("a", "someone-else", { head: "x" }), false);
  assert.ok(store.progress("a", "runner-a", { head: "h", session: "s" }));
  assert.ok(store.takeOver("a", "runner-a", "recovery"));
  assert.equal(store.takeOver("a", "runner-a", "second"), false);
  assert.equal(store.settle("a", "runner-a", "done", "late"), false);
  assert.ok(store.settle("a", "recovery", "lost", "gone"));
  assert.equal(store.settle("a", "recovery", "lost", "again"), false);
  const settled = store.get("a");
  assert.deepEqual([settled.state, settled.head, settled.session, settled.runner], ["lost", "h", "s", null]);
});

test("another turn needs a settled task, and closing needs an unchanged one", (t) => {
  const { store } = open(t);
  queued(store, "a");
  assert.throws(() => store.requeue("a", "more"), { code: "conflict" });
  store.claim("a", "runner-a", 1);
  store.settle("a", "runner-a", "done", "ok", "h1");
  const seen = store.get("a");
  assert.equal(store.requeue("a", "more").turn, 2);
  assert.throws(() => store.finalize(seen, "integrated", "h1"), { code: "conflict" });
  store.setRunner("a", "r2");
  store.settle("a", "r2", "done", "ok", "h2");
  store.finalize(store.get("a"), "archived", "h2");
  assert.throws(() => store.requeue("a", "more"), { code: "conflict" });
  assert.deepEqual(store.open("/repo"), []);
});

test("persisting overlaps keep their position and resolved ones disappear", (t) => {
  const { store } = open(t);
  const [a, main] = [
    { id: "a", head: "h1" },
    { id: "refs/heads/main", head: "m1" },
  ];
  queued(store, "a");
  store.progress("a", "runner-a", { head: "h1" });
  const finding = (path: string, detail = "d") => ({ kind: "conflict", path, symbol: null, detail });
  store.recordOverlaps("/repo", a, main, [finding("x"), finding("y")]);
  const [first] = store.overlaps("/repo");
  const clock = store.clock();
  store.recordOverlaps("/repo", a, main, [finding("x", "new detail")]);
  const expected = [{ ...first, detail: "new detail" }];
  assert.deepEqual(
    store.overlaps("/repo").map((overlap) => ({ ...overlap })),
    expected,
  );
  assert.equal(store.clock(), clock);
  store.recordOverlaps("/repo", { id: "a", head: "stale" }, main, []);
  assert.equal(store.overlaps("/repo").length, 1);
});

test("competing processes never exceed the limit", async (t) => {
  const { store, path } = open(t);
  const ids = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, "0")}`);
  for (const id of ids) queued(store, id);
  const program = `
    const { Store } = await import(${JSON.stringify(new URL("../../src/store.ts", import.meta.url).href)});
    const store = new Store(process.argv[1]); const id = process.argv[2]; const me = "runner-" + id;
    while (!store.claim(id, me, 3)) await new Promise((r) => setTimeout(r, 5));
    const running = store.active().filter((t) => t.state === "running").length;
    await new Promise((r) => setTimeout(r, 10));
    store.settle(id, me, "done", String(running)); store.close();`;
  const children = ids.map((id) =>
    spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", program, path, id], {
      stdio: "inherit",
    }),
  );
  const codes = await Promise.all(children.map(async (child) => (await once(child, "exit"))[0]));
  assert.deepEqual(new Set(codes), new Set([0]));
  for (const id of ids) {
    const settled = store.get(id);
    assert.equal(settled.state, "done");
    assert.ok(Number(settled.message) <= 3);
  }
});
