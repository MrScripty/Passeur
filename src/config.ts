import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { z } from "zod";
import { PasseurError } from "./errors.ts";
import { paths } from "./paths.ts";

const agentSchema = z.strictObject({
  type: z.enum(["codex", "muse"]),
  /** Program to run, when it is not the type's usual name on PATH. */
  program: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  /** Whether commands the agent runs may use the network. */
  network: z.boolean().default(false),
  /** Extra arguments for the agent program. */
  args: z.array(z.string()).default([]),
  /** Names of additional environment variables the agent may see. */
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
});

const configSchema = z
  .strictObject({
    max_running: z.int().min(1).max(32).default(2),
    max_minutes: z.number().positive().max(1_440).default(180),
    stop_grace_seconds: z.number().positive().max(300).default(5),
    /** How often a running task is compared with other work. */
    overlap_seconds: z.number().min(1).max(3_600).default(30),
    default_agent: z.string().optional(),
    agents: z
      .record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), agentSchema)
      .default({ codex: agentSchema.parse({ type: "codex" }), muse: agentSchema.parse({ type: "muse" }) }),
  })
  .refine((config) => !config.default_agent || config.default_agent in config.agents, {
    message: "default_agent must name one of the agents",
  });

export type AgentConfig = z.infer<typeof agentSchema>;
export type Config = z.infer<typeof configSchema>;

export async function loadConfig(path: string = paths.config()): Promise<Config> {
  let text = "{}";
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new PasseurError("invalid", `${path} is not JSON: ${(error as Error).message}`);
  }
  const result = configSchema.safeParse(value);
  if (!result.success) throw new PasseurError("invalid", `${path}:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export async function locate(program: string): Promise<string | undefined> {
  const candidates = program.includes("/")
    ? [program]
    : (process.env.PATH ?? "").split(delimiter).map((directory) => join(directory || ".", program));
  for (const candidate of candidates) {
    const runnable = await access(candidate, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runnable) return candidate;
  }
  return undefined;
}

export const programOf = (agent: AgentConfig): string => agent.program ?? agent.type;

/** The agent to use, or an error the caller can act on. */
export async function chooseAgent(config: Config, name?: string): Promise<string> {
  const names = name ? [name] : config.default_agent ? [config.default_agent] : Object.keys(config.agents);
  for (const candidate of names) {
    const agent = config.agents[candidate];
    if (!agent) {
      const known = Object.keys(config.agents).join(", ");
      throw new PasseurError("invalid", `No agent "${candidate}"; configured agents: ${known}`);
    }
    if (await locate(programOf(agent))) return candidate;
  }
  throw new PasseurError("unavailable", `Not installed or not on PATH: ${names.join(", ")}`);
}
