import { agentContract } from "../support/agent-contract.ts";

await agentContract("claude", ({ origin }, home) => ({
  agent: { env: ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] },
  variables: {
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_BASE_URL: origin,
    ANTHROPIC_API_KEY: "none",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  },
}));
