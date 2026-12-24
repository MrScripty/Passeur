import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { z } from "zod";
import { PasseurError } from "./errors.ts";
import { openRepository } from "./git.ts";
import { paths } from "./paths.ts";

export const AGENT_TYPES = ["codex", "claude", "muse", "opencode", "pumas"] as const;

const agentSchema = z
  .strictObject({
    type: z.enum(AGENT_TYPES),
    /** Program to run, when it is not the type's usual name on PATH. */
    program: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    /** Whether commands the agent runs may use the network. */
    network: z.boolean().default(false),
    /** Extra arguments for the agent program. */
    args: z.array(z.string()).default([]),
    /** Names of additional environment variables the agent may see. */
    env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
    /** For pumas: the library's folder, when several are open. */
    library: z.string().min(1).optional(),
    /** For pumas: path of `pumas-rpc`, when it is neither on PATH nor from the desktop package. */
    pumas_rpc: z.string().min(1).optional(),
  })
  .refine(({ type, library, pumas_rpc }) => type === "pumas" || !(library || pumas_rpc), {
    message: "library and pumas_rpc are only for agents of type pumas",
  });

const FULL = /^~?\//;
const NOT_FULL = "must be an absolute path, or start with ~/";
const expand = (path: string) => path.replace(/^~/, homedir());
const directory = z.string().regex(FULL, NOT_FULL).transform(expand);

const repositorySchema = z.strictObject({
  /** Command that prepares a new worktree, such as installing dependencies. */
  setup: z.string().min(1).optional(),
  /** Directories outside the worktree that `setup` may write, such as a package manager's cache. */
  setup_writes: z.array(directory).default([]),
  /** Command that tells whether work is sound, such as building and testing it. */
  check: z.string().min(1).optional(),
  check_network: z.boolean().default(false),
  /** Longest run of a command. */
  max_minutes: z.number().positive().max(1_440).default(30),
});

const configSchema = z
  .strictObject({
    max_running: z.int().min(1).max(32).default(2),
    max_minutes: z.number().positive().max(1_440).default(180),
    stop_grace_seconds: z.number().positive().max(300).default(5),
    /** How often a running task is compared with other work. */
    overlap_seconds: z.number().min(1).max(3_600).default(30),
    default_agent: z.string().optional(),
    /** By the path of any checkout. Kept out of the repository, whose content a worker can change. */
    repositories: z
      .record(z.string(), repositorySchema)
      .refine((all) => Object.keys(all).every((path) => FULL.test(path)), `every name here ${NOT_FULL}`)
      .default({}),
    agents: z
      .record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), agentSchema)
      .default(() => Object.fromEntries(AGENT_TYPES.map((type) => [type, agentSchema.parse({ type })]))),
  })
  .refine((config) => !config.default_agent || config.default_agent in config.agents, {
    message: "default_agent must name one of the agents",
  });

export type AgentConfig = z.infer<typeof agentSchema>;
export type RepositoryConfig = z.infer<typeof repositorySchema>;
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

/** Configured paths that are not repositories. */
export async function lostRepositories(config: Config): Promise<string[]> {
  const paths = Object.keys(config.repositories);
  const found = await Promise.all(paths.map((path) => openRepository(expand(path)).catch(() => undefined)));
  return paths.filter((_, index) => !found[index]);
}

/** What is configured for a repository, by its id. */
export async function repositoryConfig(config: Config, id: string): Promise<RepositoryConfig | undefined> {
  for (const [path, settings] of Object.entries(config.repositories)) {
    const repository = await openRepository(expand(path)).catch(() => undefined);
    if (repository?.id === id) return settings;
  }
  return undefined;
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
