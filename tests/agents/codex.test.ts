import { agentContract } from "../support/agent-contract.ts";

await agentContract("codex", (baseUrl) => {
  const provider = `{name="fake",base_url="${baseUrl}",env_key="FAKE_KEY",wire_api="responses"}`;
  return {
    args: ["-c", 'model_provider="fake"', "-c", `model_providers.fake=${provider}`],
    env: ["FAKE_KEY"],
    variables: (home) => ({ CODEX_HOME: home, FAKE_KEY: "none" }),
  };
});
