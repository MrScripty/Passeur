import { z } from "zod";
import type { Adapter } from "./adapter.ts";

/** Tools that reach beyond the task: other sessions, later runs, the user's devices. */
const OUTSIDE = [
  ...["CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "Workflow"],
  ...["ListAgents", "SendMessage", "PushNotification", "RemoteTrigger", "EnterWorktree"],
];
const NETWORK = ["WebFetch", "WebSearch"];
const EDITING = ["Edit", "Write", "NotebookEdit"];

const claudeEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("system"), subtype: z.literal("init"), session_id: z.string().min(1) }),
  z.object({ type: z.literal("assistant"), parent_tool_use_id: z.null() }),
  z.object({
    type: z.literal("result"),
    subtype: z.string(),
    is_error: z.boolean(),
    result: z.string().optional(),
    errors: z.array(z.string()).optional(),
  }),
]);

export const claude: Adapter = {
  program: "claude",
  // Its sandbox needs both. Without them it would refuse to start, with a less helpful message.
  needs: ["bwrap", "socat"],
  launch(turn, agent) {
    const review = turn.mode === "review";
    const settings = {
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        network: { allowedDomains: agent.network ? ["*"] : [] },
        filesystem: { denyWrite: review ? [turn.worktree] : [] },
      },
      // The sandbox confines commands; this confines the editing tools.
      permissions: { blockWritesOutsideWorkingDirectories: true },
      autoMemoryEnabled: false,
    };
    const denied = [...OUTSIDE, ...(agent.network ? [] : NETWORK), ...(review ? EDITING : [])];
    const allowed = ["Bash", ...(agent.network ? NETWORK : [])];
    const args = ["--print", "--output-format", "stream-json", "--verbose"];
    args.push("--permission-mode", review ? "dontAsk" : "acceptEdits", "--permission-prompts", "none");
    args.push("--allowed-tools", allowed.join(","), "--disallowed-tools", denied.join(","));
    // The user's own settings may add hooks and MCP servers, including this one.
    args.push("--setting-sources", "project", "--strict-mcp-config", "--settings", JSON.stringify(settings));
    if (agent.model) args.push("--model", agent.model);
    if (turn.session) args.push("--resume", turn.session);
    return { args: [...args, ...agent.args] };
  },
  read(raw) {
    const { data: event } = claudeEvent.safeParse(raw);
    switch (event?.type) {
      case "system":
        return [{ kind: "session", id: event.session_id }];
      case "assistant":
        return [{ kind: "working" }];
      case "result": {
        const text = event.result ?? "";
        if (event.subtype === "success" && !event.is_error)
          return [
            { kind: "message", text },
            { kind: "end", ok: true },
          ];
        const reason = event.errors?.join("\n") || text || event.subtype;
        return [{ kind: "end", ok: false, reason }];
      }
      default:
        return [];
    }
  },
};
