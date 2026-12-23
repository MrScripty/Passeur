import assert from "node:assert/strict";
import { agentContract } from "../support/agent-contract.ts";
import { describePumas, FAKE_PUMAS_RPC, GENERATIONS, pumasModel } from "../support/pumas.ts";

await agentContract(
  "pumas",
  (model, home) => {
    model.models = { object: "list", data: [pumasModel("fake-model")] };
    return {
      agent: { pumas_rpc: FAKE_PUMAS_RPC, env: ["FAKE_PUMAS", "OPENCODE_DISABLE_MODELS_FETCH"] },
      variables: {
        HOME: home,
        FAKE_PUMAS: describePumas(home, model.origin),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
      },
    };
  },
  ({ headers }) => {
    for (const [name, value] of Object.entries(GENERATIONS)) assert.equal(headers[name], value);
  },
);
