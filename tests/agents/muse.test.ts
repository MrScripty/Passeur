import { agentContract } from "../support/agent-contract.ts";

await agentContract("muse", (baseUrl) => ({
  args: ["--provider", "meta", "--base-url", baseUrl],
  env: ["META_API_KEY"],
  variables: (home) => ({ HOME: home, META_API_KEY: "none" }),
}));
