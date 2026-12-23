/**
 * How to run each agent for one turn, and how to read what it reports. Agents run without a terminal,
 * inside their own sandbox; anything their policy does not allow is refused rather than asked about.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentConfig } from "./config.ts";
import type { Mode } from "./store.ts";

export type Turn = Readonly<{
  worktree: string;
  mode: Mode;
  /** File holding the prompt. It is also the agent's standard input. */
  promptFile: string;
  session: string | null;
}>;

export type AgentEvent =
  | Readonly<{ kind: "session"; id: string }>
  | Readonly<{ kind: "message"; text: string }>
  | Readonly<{ kind: "end"; ok: boolean; reason?: string }>;

type Adapter = Readonly<{
  args(turn: Turn, agent: AgentConfig): string[];
  /** Reads one event. Events that carry nothing Passeur uses give an empty list. */
  read(event: unknown): AgentEvent[];
}>;

const codexEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.started"), thread_id: z.string().min(1) }),
  z.object({
    type: z.literal("item.completed"),
    item: z.object({ type: z.literal("agent_message"), text: z.string() }),
  }),
  z.object({ type: z.literal("turn.completed") }),
  z.object({ type: z.literal("turn.failed"), error: z.object({ message: z.string() }) }),
]);

const codex: Adapter = {
  args(turn, agent) {
    const settings = [
      'approval_policy="never"',
      `sandbox_mode="${turn.mode === "review" ? "read-only" : "workspace-write"}"`,
      `sandbox_workspace_write.network_access=${agent.network}`,
    ].flatMap((setting) => ["-c", setting]);
    // The user's own configuration may add MCP servers, including this one.
    const common = ["--json", "--ignore-user-config", ...settings, ...agent.args];
    if (agent.model) common.push("--model", agent.model);
    return turn.session ? ["exec", "resume", ...common, turn.session, "-"] : ["exec", ...common, "-"];
  },
  read(raw) {
    const { data: event } = codexEvent.safeParse(raw);
    switch (event?.type) {
      case "thread.started":
        return [{ kind: "session", id: event.thread_id }];
      case "item.completed":
        return [{ kind: "message", text: event.item.text }];
      case "turn.completed":
        return [{ kind: "end", ok: true }];
      case "turn.failed":
        return [{ kind: "end", ok: false, reason: event.error.message }];
      default:
        return [];
    }
  },
};

const museStream = z.object({ stream: z.object({ kind: z.literal("session"), id: z.string().min(1) }) });
const museEnd = museStream.extend({
  payload: z.object({
    kind: z.literal("run_terminal"),
    terminal: z.string(),
    text: z.string().nullish(),
    reason: z.unknown(),
  }),
});

const muse: Adapter = {
  args(turn, agent) {
    const args = ["exec", "--json", "--workspace", turn.worktree, "--prompt-file", turn.promptFile];
    // Muse continues a session that exists and otherwise creates it under this id.
    args.push("--session-id", turn.session ?? randomUUID());
    args.push("--approval-mode", "never", "--disable-request-user-input");
    args.push("--sandbox-network", agent.network ? "enabled" : "restricted");
    if (turn.mode === "review") args.push("--disable-write", "--disable-shell");
    if (agent.model) args.push("--model", agent.model);
    return [...args, ...agent.args];
  },
  read(raw) {
    const events: AgentEvent[] = [];
    const session = museStream.safeParse(raw).data;
    if (session) events.push({ kind: "session", id: session.stream.id });
    const end = museEnd.safeParse(raw).data?.payload;
    if (end?.text) events.push({ kind: "message", text: end.text });
    if (end?.terminal === "completed") events.push({ kind: "end", ok: true });
    else if (end) {
      const reason = typeof end.reason === "string" ? end.reason : JSON.stringify(end.reason);
      events.push({ kind: "end", ok: false, reason: `${end.terminal}: ${reason}` });
    }
    return events;
  },
};

export const adapters: Readonly<Record<AgentConfig["type"], Adapter>> = { codex, muse };

const ALLOWED =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|TZ|TERM|TMPDIR|XDG_[A-Z_]+|CODEX_HOME|(HTTPS?|ALL|NO)_PROXY)$/i;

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

Task:
${prompt}
`;
}
