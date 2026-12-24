import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PasseurError } from "./errors.ts";
import * as operations from "./operations.ts";
import type { Store } from "./store.ts";
import { VERSION } from "./version.ts";

const INSTRUCTIONS = `Passeur gives coding tasks to other agents, each in its own Git worktree and branch.
1. submit each independent task. The agent sees only your prompt and the repository, so state the goal, limits and checks.
2. wait, passing back the last cursor, until tasks finish or warnings appear.
3. A finished turn may end with a question or incomplete work: read it, and use respond to continue the same agent.
4. result gives the changed files, current warnings and, if the user configured one, the outcome of the repository's check.
   Review the branch, test it and merge it yourself with Git.
5. finalize every task: integrated once merged, archived to keep unmerged work under a ref.
Warnings mean that work in progress collides: "conflict" cannot be merged by Git; "changed-dependency" merges cleanly but
leaves code that no longer fits; "broken-merge" passes the repository's check on each side but not merged. Merge one task, then respond to the other with update set once its turn ends, or cancel
it. The shared_changes in a result are not warnings: both sides changed the same thing, so read those places when you merge.`;

const taskId = z.uuid().describe("task_id from submit");

async function answer(work: () => Promise<object>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work(), null, 1) }] };
  } catch (error) {
    if (!(error instanceof PasseurError)) console.error(error);
    const text =
      error instanceof PasseurError ? `${error.code}: ${error.message}` : `internal error: ${error}`;
    return { isError: true, content: [{ type: "text", text }] };
  }
}

export function createServer(openStore: () => Store): McpServer {
  const server = new McpServer({ name: "passeur", version: VERSION }, { instructions: INSTRUCTIONS });
  const directory = z.string().min(1).default(process.cwd()).describe("Directory inside the repository");

  server.registerTool(
    "submit",
    {
      description:
        "Start a task with another agent in a new worktree. Returns at once; the task outlives this session.",
      inputSchema: z.strictObject({
        title: z.string().trim().min(1).max(100).describe("Short name, also used as the commit subject"),
        prompt: z.string().trim().min(1).max(200_000).describe("Everything the agent needs to know"),
        mode: z.enum(["implement", "review"]).default("implement").describe("A review cannot change files"),
        agent: z.string().optional().describe("Configured agent; by default the first one installed"),
        base: z.string().optional().describe("Commit or branch to start from. Default: your current commit"),
        target: z.string().optional().describe("Branch the work is meant for. Default: your current branch"),
        directory,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (request) => answer(() => operations.submit(openStore(), request)),
  );

  server.registerTool(
    "wait",
    {
      description:
        "Wait until a task finishes its turn or a new collision warning appears. Lists what is new since `after`, and what is still active.",
      inputSchema: z.strictObject({
        after: z.int().min(0).default(0).describe("cursor from the previous call; 0 lists everything open"),
        timeout_seconds: z.number().min(0).max(600).default(45),
        task_id: taskId.optional().describe("Only this task. Default: every open task in the repository"),
        directory,
      }),
      annotations: { readOnlyHint: true },
    },
    ({ after, timeout_seconds, task_id, directory }, { signal }) => {
      const request = { directory, taskId: task_id, after, timeoutMs: timeout_seconds * 1_000 };
      return answer(() => operations.wait(openStore(), request, signal));
    },
  );

  server.registerTool(
    "respond",
    {
      description:
        "Continue a task whose turn has ended: answer its question, correct it or ask for more. Same agent session and branch.",
      inputSchema: z.strictObject({
        task_id: taskId,
        message: z.string().trim().min(1).max(200_000),
        update: z
          .boolean()
          .default(false)
          .describe(
            "First merge the target branch into the task's worktree, so the agent works on top of what was merged since. It is told to resolve any conflicts.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ task_id, message, update }) => answer(() => operations.respond(openStore(), task_id, message, update)),
  );

  server.registerTool(
    "cancel",
    {
      description:
        "Stop a task's agent and everything it started. Its work so far is committed to its branch.",
      inputSchema: z.strictObject({ task_id: taskId }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ task_id }) => answer(() => operations.cancel(openStore(), task_id)),
  );

  server.registerTool(
    "result",
    {
      description:
        "The agent's full message, the branch and commit holding its work, changed files, current warnings, and changes shared with other work.",
      inputSchema: z.strictObject({ task_id: taskId }),
      annotations: { readOnlyHint: true },
    },
    ({ task_id }) => answer(() => operations.result(openStore(), task_id)),
  );

  server.registerTool(
    "finalize",
    {
      description:
        "Close a task and remove its worktree and branch. `integrated` is refused unless the target branch contains the work. `archived` keeps it under refs/passeur/archive. Files ignored by Git are deleted.",
      inputSchema: z.strictObject({
        task_id: taskId,
        disposition: z.enum(["integrated", "archived"]),
        into: z.string().optional().describe("Branch it was merged into, if not the task's target"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    ({ task_id, disposition, into }) =>
      answer(() => operations.finalize(openStore(), task_id, disposition, into)),
  );
  return server;
}

export async function serve(openStore: () => Store): Promise<void> {
  await createServer(openStore).connect(new StdioServerTransport());
}
