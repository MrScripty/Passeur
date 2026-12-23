/** The agents Passeur can run, and what it tells them. Each adapter knows one program's arguments and events. */
import type { Adapter } from "./agents/adapter.ts";
import { claude } from "./agents/claude.ts";
import { codex } from "./agents/codex.ts";
import { muse } from "./agents/muse.ts";
import { opencode } from "./agents/opencode.ts";
import { pumas } from "./agents/pumas.ts";
import { type AgentConfig, type Config, locate } from "./config.ts";
import { PasseurError } from "./errors.ts";
import type { Mode } from "./store.ts";

export const adapters: Readonly<Record<AgentConfig["type"], Adapter>> = {
  codex,
  claude,
  muse,
  opencode,
  pumas,
};

export const programOf = (agent: AgentConfig): string => agent.program ?? adapters[agent.type].program;

/** Programs the agent needs that are not installed. */
export async function missingFor(agent: AgentConfig): Promise<string[]> {
  const programs = [programOf(agent), ...(adapters[agent.type].needs ?? [])];
  const found = await Promise.all(programs.map(locate));
  return programs.filter((_, index) => !found[index]);
}

/** The agent to use, or an error the caller can act on. */
export async function chooseAgent(config: Config, name?: string): Promise<string> {
  const names = name ? [name] : config.default_agent ? [config.default_agent] : Object.keys(config.agents);
  const missing = new Set<string>();
  for (const candidate of names) {
    const agent = config.agents[candidate];
    if (!agent) {
      const known = Object.keys(config.agents).join(", ");
      throw new PasseurError("invalid", `No agent "${candidate}"; configured agents: ${known}`);
    }
    const programs = await missingFor(agent);
    if (programs.length === 0) return candidate;
    for (const program of programs) missing.add(program);
  }
  throw new PasseurError("unavailable", `Not installed or not on PATH: ${[...missing].join(", ")}`);
}

const ALLOWED =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|TZ|TERM|TMPDIR|XDG_[A-Z_]+|CODEX_HOME|CLAUDE_CONFIG_DIR|(HTTPS?|ALL|NO)_PROXY)$/i;

/** Agents see an ordinary login environment, not whatever secrets the caller happens to hold. */
export function agentEnvironment(agent: AgentConfig): NodeJS.ProcessEnv {
  const visible = Object.entries(process.env).filter(
    ([name]) => ALLOWED.test(name) || agent.env.includes(name),
  );
  return Object.fromEntries(visible);
}

const RULES: Readonly<Record<Mode, string>> = {
  implement: `You are working in your own Git worktree, created for this task. Change files there as needed.
You do not need to commit: everything you leave in the worktree, except ignored files, is committed when you finish.
Do not merge, push, or touch other worktrees or branches.`,
  review: `You are reviewing in your own Git worktree, created for this task. Do not change anything.
Report what you find, with file and line references.`,
};

export function firstPrompt(mode: Mode, prompt: string): string {
  return `${RULES[mode]}
No one can answer while you work, and anything outside your sandbox is refused. If you cannot continue without
an answer, stop and end with the question; the answer will arrive as your next message.
Finish with a short summary: what you did, what you checked, and what is left.

Read AGENTS.md or CLAUDE.md first if the repository has one, and follow it.

Task:
${prompt}
`;
}
