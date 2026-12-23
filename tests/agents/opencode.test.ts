import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentContract } from "../support/agent-contract.ts";

await agentContract("opencode", ({ baseUrl }, home) => {
  const fake = {
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: baseUrl, apiKey: "none" },
    models: { "fake-model": { limit: { context: 32_000, output: 4_000 } } },
  };
  const config = join(process.env.XDG_CONFIG_HOME ?? "", "opencode");
  mkdirSync(config);
  writeFileSync(join(config, "opencode.json"), JSON.stringify({ providers: { fake } }));
  return {
    agent: { model: "fake/fake-model", env: ["OPENCODE_DISABLE_MODELS_FETCH"] },
    variables: { HOME: home, OPENCODE_DISABLE_MODELS_FETCH: "1" },
  };
});
