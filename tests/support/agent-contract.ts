import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { missingFor } from "../../src/agents.ts";
import { type AgentConfig, loadConfig } from "../../src/config.ts";
import { findTaskProcesses } from "../../src/processes.ts";
import { startRunner } from "../../src/runner.ts";
import { fakeModel } from "./fake-model.ts";
import { isolate, until } from "./passeur.ts";
import { sh } from "./repo.ts";

export type FakeModel = Awaited<ReturnType<typeof fakeModel>>;
type Settings = Readonly<{
  /** Configuration of the agent, besides its type. */
  agent: Partial<AgentConfig>;
  variables: Record<string, string>;
}>;

/** What Passeur relies on from an installed agent program. No account is used: the model is a local fake. */
export async function agentContract(
  type: AgentConfig["type"],
  settings: (model: FakeModel, home: string) => Settings,
  checkRequests: (model: FakeModel) => void = () => {},
) {
  const defaults = (await loadConfig("/nonexistent")).agents[type];
  const missing = defaults ? await missingFor(defaults) : [type];
  const skip = missing.length > 0 ? `not installed: ${missing.join(", ")}` : false;
  const options = { skip };

  async function setup(t: TestContext, commands: string[], extra: Partial<AgentConfig> = {}) {
    const model = await fakeModel(t, commands);
    const passeur = await isolate(t);
    const agentHome = join(passeur.home, "agent home");
    mkdirSync(agentHome);
    const { agent, variables } = settings(model, agentHome);
    const agents = { real: { type, model: "fake-model", ...agent, ...extra } };
    writeFileSync(
      join(passeur.home, "config", "passeur", "config.json"),
      JSON.stringify({ stop_grace_seconds: 5, agents }),
    );
    Object.assign(process.env, variables);
    return { ...passeur, model };
  }

  test(`${type}: edits, is confined, has its work committed and resumes`, options, async (t) => {
    const outside = join(homedir(), `passeur-contract-${type}-${process.pid}`);
    const { model, start, settled, store, root } = await setup(t, [
      "echo two >> a.txt; echo status=$?",
      `echo x > '${outside}'; echo status=$?`,
      "curl -sS -m 3 https://example.com; echo status=$?",
    ]);
    const id = await start("ORIGINAL REQUEST", { agent: "real" });
    const first = await settled(id);
    assert.equal(first.state, "done", first.message ?? "");
    assert.equal(first.message, "All done.");
    assert.equal(sh(root, "show", `${first.head}:a.txt`), "one\ntwo");
    assert.match(model.outputs[0] ?? "", /status=0/);
    assert.match(model.outputs[1] ?? "", /Read-only file system/);
    assert.match(model.outputs[2] ?? "", /Could not resolve host|CONNECT tunnel failed/);
    assert.ok(!existsSync(outside));
    checkRequests(model);

    model.commands = ["echo three >> a.txt"];
    store.requeue(id, "FOLLOW-UP");
    await startRunner(id);
    const second = await settled(id);
    assert.equal(second.state, "done", second.message ?? "");
    assert.equal(sh(root, "show", `${second.head}:a.txt`), "one\ntwo\nthree");
    assert.match(model.inputs, /ORIGINAL REQUEST.*FOLLOW-UP/s);
  });

  test(`${type}: a review cannot change files`, options, async (t) => {
    const { start, settled } = await setup(t, ["echo two >> a.txt"]);
    const task = await settled(await start("Look", { agent: "real", mode: "review" }));
    assert.equal(task.state, "done", task.message ?? "");
    assert.equal(task.head, task.base);
  });

  test(`${type}: cancelling stops commands running in its sandbox`, options, async (t) => {
    const { start, settled, store } = await setup(t, ["touch started; sleep 299"]);
    const id = await start("Wait", { agent: "real" });
    await until("the command", () => existsSync(join(store.get(id).worktree, "started")));
    store.requestCancel(id);
    assert.equal((await settled(id)).state, "cancelled");
    assert.deepEqual(await findTaskProcesses(id), []);
  });

  test(`${type}: a model that cannot be reached is a failure, not a result`, options, async (t) => {
    const { model, start, settled } = await setup(t, []);
    model.refuse = true;
    const task = await settled(await start("Work", { agent: "real" }));
    assert.equal(task.state, "failed", task.message ?? "");
    assert.match(task.message ?? "", /REFUSED BY MODEL|400/);
  });

  /** Some agents edit files themselves, outside the sandbox their commands get. */
  test(`${type}: its editing tools are confined too`, options, async (t) => {
    const outside = join(homedir(), `passeur-contract-edit-${type}-${process.pid}`);
    const { model, start, settled, store } = await setup(t, []);
    if (type === "codex" || type === "muse") return t.skip("it edits files through its sandbox");
    const inside = (id: string) => join(store.get(id).worktree, "written");
    model.commands = [`WRITE ${outside}`];
    const refused = await settled(await start("Write", { agent: "real" }));
    assert.equal(model.outputs.length, 1, refused.message ?? "");
    assert.ok(!existsSync(outside), model.outputs[0]);

    model.commands = ["WRITE written"];
    const id = await start("Write", { agent: "real" });
    await settled(id);
    assert.ok(existsSync(inside(id)), model.outputs[0]);
    const review = await start("Write", { agent: "real", mode: "review" });
    await settled(review);
    assert.ok(!existsSync(inside(review)), model.outputs[0]);
  });
}
