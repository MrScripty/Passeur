import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Adapter, AgentEvent } from "./adapter.ts";

const museStream = z.object({ stream: z.object({ kind: z.literal("session"), id: z.string().min(1) }) });
const museEnd = museStream.extend({
  payload: z.object({
    kind: z.literal("run_terminal"),
    terminal: z.string(),
    text: z.string().nullish(),
    reason: z.unknown(),
  }),
});

export const muse: Adapter = {
  program: "muse",
  launch(turn, agent) {
    const args = ["exec", "--json", "--workspace", turn.worktree, "--prompt-file", turn.promptFile];
    // Muse continues a session that exists and otherwise creates it under this id.
    args.push("--session-id", turn.session ?? randomUUID());
    args.push("--approval-mode", "never", "--disable-request-user-input");
    args.push("--sandbox-network", agent.network ? "enabled" : "restricted");
    if (turn.mode === "review") args.push("--disable-write", "--disable-shell");
    if (agent.model) args.push("--model", agent.model);
    return { args: [...args, ...agent.args] };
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
