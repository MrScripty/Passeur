import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { findModel } from "../../src/agents/pumas.ts";
import type { AgentConfig } from "../../src/config.ts";
import { fakeModel } from "../support/fake-model.ts";
import { describePumas, FAKE_PUMAS_RPC, pumasModel } from "../support/pumas.ts";
import { temporary } from "../support/repo.ts";

const agent: AgentConfig = { type: "pumas", network: false, args: [], env: [], pumas_rpc: FAKE_PUMAS_RPC };
const parserless = pumasModel("mute", {
  tool_calls: { state: "unavailable", reason: "no_matching_rule", detail: "no rule matches its template" },
});
const image = pumasModel("painter", { capabilities: ["images", "image_generation"] });

async function pumas(t: TestContext, models: object[], version?: string, roots?: string[]) {
  const server = await fakeModel(t, []);
  server.models = {
    object: "list",
    data: models,
    unavailable: [{ id: "lost", profiles: [], code: "x", reason: "its router is reconnecting" }],
  };
  process.env.FAKE_PUMAS = describePumas(temporary(t), server.origin, version, roots);
  return server;
}
const refuses = (settings: Partial<AgentConfig>, message: RegExp) =>
  assert.rejects(findModel({ ...agent, ...settings }), { code: "unavailable", message });

test("the only chat model that can call tools is used, with its context and the server's identity", async (t) => {
  const { baseUrl } = await pumas(t, [parserless, image, pumasModel("coder")]);
  const found = await findModel(agent);
  assert.equal(found.model, "coder");
  assert.equal(found.context, 32_768);
  assert.equal(found.baseUrl, baseUrl);
  assert.deepEqual(Object.keys(found.headers), ["Pumas-Instance-Generation", "Pumas-Service-Generation"]);
});

test("a choice Pumas leaves open is the user's", async (t) => {
  await pumas(t, [pumasModel("one"), pumasModel("two")]);
  await refuses({}, /set "model" to one of: one, two/);
  assert.equal((await findModel({ ...agent, model: "two" })).model, "two");
  await pumas(t, [pumasModel("one")], "0.9.0", ["/a", "/b"]);
  await refuses({}, /set "library" to one of: \/a, \/b/);
  assert.equal((await findModel({ ...agent, library: "/b" })).model, "one");
});

test("what is missing is explained", async (t) => {
  await pumas(t, []);
  await refuses({}, /serves no chat model/);
  await refuses({ model: "lost" }, /not serving lost: its router is reconnecting/);
  await refuses({ library: "/elsewhere" }, /not running.*no live HTTP owner/s);
  await refuses({ pumas_rpc: "/nonexistent" }, /not installed/);
  await pumas(t, [parserless]);
  await refuses({ model: "mute" }, /cannot call tools here: no rule matches its template/);
  await pumas(t, [pumasModel("one")], "0.8.2");
  await refuses({}, /0\.8\.2 is running, but 0\.9\.0 or newer is needed/);
  await pumas(t, [], "0.9.0", []);
  await refuses({}, /No Pumas library is open/);
});
