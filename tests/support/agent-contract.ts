import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { locate } from "../../src/config.ts";
import { findTaskProcesses } from "../../src/processes.ts";
import { startRunner } from "../../src/runner.ts";
import { fakeModel } from "./fake-model.ts";
import { isolate, until } from "./passeur.ts";
import { sh } from "./repo.ts";

type Settings = Readonly<{ args: string[]; env: string[]; variables(home: string): Record<string, string> }>;

/** What Passeur relies on from an installed agent CLI. No account is used: the model is a local fake. */
export async function agentContract(type: "codex" | "muse", settings: (baseUrl: string) => Settings) {
  const skip = (await locate(type)) ? false : `${type} is not installed`;

  async function setup(t: Parameters<typeof isolate>[0], commands: string[]) {
    const model = await fakeModel(t, commands);
    const { args, env, variables } = settings(model.baseUrl);
    const agents = { real: { type, model: "fake-model", args, env } };
    const passeur = await isolate(t, { stop_grace_seconds: 5, agents });
    const agentHome = join(passeur.home, "agent home");
    mkdirSync(agentHome);
    Object.assign(process.env, variables(agentHome));
    return { ...passeur, model };
  }

  test(`${type}: edits, is confined, has its work committed and resumes`, { skip }, async (t) => {
    const outside = join(homedir(), `passeur-contract-${process.pid}`);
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
    assert.match(model.outputs[2] ?? "", /Could not resolve host/);
    assert.ok(!existsSync(outside));

    model.commands = ["echo three >> a.txt"];
    store.requeue(id, "FOLLOW-UP");
    await startRunner(id);
    const second = await settled(id);
    assert.equal(second.state, "done", second.message ?? "");
    assert.equal(sh(root, "show", `${second.head}:a.txt`), "one\ntwo\nthree");
    assert.match(model.inputs, /ORIGINAL REQUEST.*FOLLOW-UP/s);
  });

  test(`${type}: a review cannot change files`, { skip }, async (t) => {
    const { start, settled } = await setup(t, ["echo two >> a.txt"]);
    const task = await settled(await start("Look", { agent: "real", mode: "review" }));
    assert.equal(task.state, "done", task.message ?? "");
    assert.equal(task.head, task.base);
  });

  test(`${type}: cancelling stops commands running in its sandbox`, { skip }, async (t) => {
    const { start, settled, store } = await setup(t, ["touch started; sleep 299"]);
    const id = await start("Wait", { agent: "real" });
    await until("the command", () => existsSync(join(store.get(id).worktree, "started")));
    store.requestCancel(id);
    assert.equal((await settled(id)).state, "cancelled");
    assert.deepEqual(await findTaskProcesses(id), []);
  });
}
