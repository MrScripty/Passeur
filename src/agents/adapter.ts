import type { AgentConfig } from "../config.ts";
import type { Mode } from "../store.ts";

export type Turn = Readonly<{
  worktree: string;
  mode: Mode;
  /** File holding the prompt. It is also the agent's standard input. */
  promptFile: string;
  /** Private to the task and not writable by the agent. */
  directory: string;
  session: string | null;
}>;

export type AgentEvent =
  | Readonly<{ kind: "session"; id: string }>
  | Readonly<{ kind: "message"; text: string }>
  /** The agent went on after an end, so that was not the end of the turn. */
  | Readonly<{ kind: "working" }>
  | Readonly<{ kind: "end"; ok: boolean; reason?: string }>;

export type Launch = Readonly<{
  args: string[];
  /** Set when the agent is started through another program. */
  program?: string;
  env?: Readonly<Record<string, string>>;
}>;

export type Adapter = Readonly<{
  /** Usual name of the agent's program. */
  program: string;
  /** Other programs it cannot run without. */
  needs?: readonly string[];
  /** For `doctor`: what it would use now, or an error saying why it cannot run. */
  check?(agent: AgentConfig): Promise<string>;
  launch(turn: Turn, agent: AgentConfig): Launch | Promise<Launch>;
  /** Reads one event. Events that carry nothing Passeur uses give an empty list. */
  read(event: unknown): AgentEvent[];
}>;
