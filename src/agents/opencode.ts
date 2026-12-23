import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type AgentConfig, locate } from "../config.ts";
import { PasseurError } from "../errors.ts";
import { confine, confinedScript } from "../sandbox.ts";
import type { Adapter, AgentEvent, Launch, Turn } from "./adapter.ts";

const part = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), sessionID: z.string().min(1), part: z.object(shape) });

const opencodeEvent = z.discriminatedUnion("type", [
  part("step_start", {}),
  part("text", { text: z.string() }),
  part("step_finish", { reason: z.string() }),
  z.object({ type: z.literal("error"), sessionID: z.string().optional(), error: z.unknown() }),
]);
const errorText = z.object({ data: z.object({ message: z.string() }) }).transform(({ data }) => data.message);

const directory = (variable: string, ...fallback: string[]) =>
  join(process.env[variable] || join(homedir(), ...fallback), "opencode");

type Provider = Readonly<{ id: string; model: string; definition: object }>;

/**
 * OpenCode runs commands with the user's full authority, so Passeur confines it: the program itself can
 * write to the worktree and its own data, and its commands only to the worktree, without network.
 */
export async function launchOpencode(turn: Turn, agent: AgentConfig, provider?: Provider): Promise<Launch> {
  const [bwrap, bash, program] = await Promise.all(
    ["bwrap", "bash", agent.program ?? "opencode"].map(locate),
  );
  if (!bwrap || !bash || !program) throw new PasseurError("unavailable", "OpenCode needs bwrap and bash");
  const own = [
    directory("XDG_DATA_HOME", ".local", "share"),
    directory("XDG_CACHE_HOME", ".cache"),
    directory("XDG_STATE_HOME", ".local", "state"),
  ];
  await Promise.all(own.map((path) => mkdir(path, { recursive: true, mode: 0o700 })));

  const review = turn.mode === "review";
  const worktree = review ? { writable: [], readOnly: [turn.worktree] } : { writable: [turn.worktree] };
  // OpenCode recognises a shell by its name.
  const shell = join(turn.directory, "bash");
  const script = confinedScript(bwrap, { ...worktree, network: agent.network }, bash);
  await writeFile(shell, script, { mode: 0o700 });

  const deny = [
    "*_*", // tools of MCP servers, and OpenCode's own for other sessions and later runs
    "question",
    ...(agent.network ? [] : ["webfetch", "websearch", "execute"]),
    ...(review ? ["edit", "write", "patch"] : []),
  ];
  const config = {
    update: "disable",
    shell,
    permissions: deny.map((action) => ({ action, resource: "*", effect: "deny" })),
    ...(provider ? { providers: { [provider.id]: provider.definition } } : {}),
  };
  const model = provider ? `${provider.id}/${provider.model}` : agent.model;
  const args = [
    ...confine({ ...worktree, writable: [...worktree.writable, ...own], network: true }),
    program,
  ];
  args.push("run", "--standalone", "--format", "json", "--auto");
  if (model) args.push("--model", model);
  if (turn.session) args.push("--session", turn.session);
  return {
    program: bwrap,
    args: [...args, ...agent.args],
    env: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
      // A repository's own plugins would run outside the sandbox its commands get.
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    },
  };
}

export const opencode: Adapter = {
  program: "opencode",
  needs: ["bwrap"],
  launch: (turn, agent) => launchOpencode(turn, agent),
  read(raw) {
    const { data: event } = opencodeEvent.safeParse(raw);
    if (!event) return [];
    const events: AgentEvent[] = event.sessionID ? [{ kind: "session", id: event.sessionID }] : [];
    if (event.type === "step_start") events.push({ kind: "working" });
    else if (event.type === "text") events.push({ kind: "message", text: event.part.text });
    else if (event.type === "error") {
      const reason = errorText.safeParse(event.error).data ?? JSON.stringify(event.error);
      events.push({ kind: "end", ok: false, reason });
    } else if (event.part.reason === "stop") events.push({ kind: "end", ok: true });
    else if (event.part.reason !== "tool-calls")
      events.push({ kind: "end", ok: false, reason: `The model stopped early: ${event.part.reason}` });
    return events;
  },
};
