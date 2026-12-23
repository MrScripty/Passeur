import { z } from "zod";
import type { Adapter } from "./adapter.ts";

const codexEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.started"), thread_id: z.string().min(1) }),
  z.object({
    type: z.literal("item.completed"),
    item: z.object({ type: z.literal("agent_message"), text: z.string() }),
  }),
  z.object({ type: z.literal("turn.completed") }),
  z.object({ type: z.literal("turn.failed"), error: z.object({ message: z.string() }) }),
]);

export const codex: Adapter = {
  program: "codex",
  launch(turn, agent) {
    const settings = [
      'approval_policy="never"',
      `sandbox_mode="${turn.mode === "review" ? "read-only" : "workspace-write"}"`,
      `sandbox_workspace_write.network_access=${agent.network}`,
    ].flatMap((setting) => ["-c", setting]);
    // The user's own configuration may add MCP servers, including this one.
    const common = ["--json", "--ignore-user-config", ...settings, ...agent.args];
    if (agent.model) common.push("--model", agent.model);
    return {
      args: turn.session ? ["exec", "resume", ...common, turn.session, "-"] : ["exec", ...common, "-"],
    };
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
