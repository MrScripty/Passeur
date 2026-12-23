import { agentContract } from "../support/agent-contract.ts";

await agentContract("muse", ({ baseUrl }, home) => ({
  agent: { args: ["--provider", "meta", "--base-url", baseUrl], env: ["META_API_KEY"] },
  variables: { HOME: home, META_API_KEY: "none" },
}));
