import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chooseAgent } from "../../src/agents.ts";
import { loadConfig } from "../../src/config.ts";
import { temporary } from "../support/repo.ts";

test("no configuration is needed", async (t) => {
  const config = await loadConfig(join(temporary(t), "absent.json"));
  assert.deepEqual(Object.keys(config.agents), ["codex", "claude", "muse", "opencode", "pumas"]);
  assert.equal(config.agents.codex?.network, false);
});

test("mistakes are named instead of ignored", async (t) => {
  const path = join(temporary(t), "config.json");
  for (const [text, expected] of [
    ["{", /not JSON/],
    ['{"max_runing": 3}', /max_runing/],
    ['{"agents": {"x": {"type": "gpt"}}}', /agents\.x\.type/],
    ['{"default_agent": "nobody"}', /default_agent/],
    ['{"repositories": {"project": {"setup": "x"}}}', /absolute path/],
    ['{"repositories": {"/p": {"check_it": "x"}}}', /check_it/],
    ['{"agents": {"x": {"type": "codex", "library": "/x"}}}', /only for agents of type pumas/],
  ] as const) {
    writeFileSync(path, text);
    await assert.rejects(loadConfig(path), (error: Error & { code?: string }) => {
      assert.equal(error.code, "invalid");
      assert.match(error.message, expected);
      return true;
    });
  }
});

test("the first installed agent is the default", async (t) => {
  const path = join(temporary(t), "config.json");
  const agents = {
    missing: { type: "codex", program: "/nonexistent" },
    present: { type: "muse", program: process.execPath },
  };
  writeFileSync(path, JSON.stringify({ agents }));
  const config = await loadConfig(path);
  assert.equal(await chooseAgent(config), "present");
  await assert.rejects(chooseAgent(config, "missing"), { code: "unavailable" });
  await assert.rejects(chooseAgent(config, "other"), { code: "invalid" });
});
