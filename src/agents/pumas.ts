/** Runs OpenCode on a model that Pumas Library serves on this machine. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { type AgentConfig, locate } from "../config.ts";
import { PasseurError } from "../errors.ts";
import type { Adapter } from "./adapter.ts";
import { launchOpencode, opencode } from "./opencode.ts";

const MINIMUM = [0, 9] as const;
const TIMEOUT_MS = 10_000;
/** Where the desktop package installs it. */
const INSTALLED = "/opt/Pumas Library/resources/pumas-rpc";

const librariesSchema = z.object({
  cli_schema_version: z.literal(1),
  libraries: z.array(
    z.object({ library_root: z.string(), owner: z.object({ status: z.string() }).nullable() }),
  ),
});

const descriptionSchema = z.object({
  service_generation: z.string().min(1),
  instance: z.object({ generation: z.string().min(1) }),
  endpoint: z.url({ protocol: /^http$/, hostname: /^127\.0\.0\.1$/ }),
  build_info: z.object({
    package_version: z.string(),
    schemas: z.array(z.object({ name: z.string(), version: z.int() })),
  }),
});

const modelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      capabilities: z.array(z.string()).optional(),
      context_length: z.int().positive().optional(),
      tool_calls: z.object({ state: z.string(), detail: z.string().optional() }).optional(),
    }),
  ),
  unavailable: z.array(z.object({ id: z.string(), reason: z.string() })).optional(),
});

const unavailable = (message: string) => new PasseurError("unavailable", message);

async function ask<T>(program: string, args: string[], schema: z.ZodType<T>): Promise<T> {
  let output: string;
  try {
    output = (await promisify(execFile)(program, args, { timeout: TIMEOUT_MS, maxBuffer: 1 << 24 })).stdout;
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string };
    throw unavailable(`Pumas Library is not running or did not answer. ${(stderr || message).trim()}`);
  }
  try {
    return schema.parse(JSON.parse(output));
  } catch (error) {
    throw unavailable(`pumas-rpc ${args[0]} gave an answer this version does not understand: ${error}`);
  }
}

async function findLibrary(rpc: string): Promise<string> {
  const { libraries } = await ask(rpc, ["--discover-local"], librariesSchema);
  const running = libraries.filter(({ owner }) => owner?.status === "ready").map((l) => l.library_root);
  const [only, ...others] = running;
  if (only && others.length === 0) return only;
  throw unavailable(
    only
      ? `Several Pumas libraries are open; set "library" to one of: ${running.join(", ")}`
      : "No Pumas library is open. Start Pumas Library and load a chat model.",
  );
}

export type Served = Readonly<{
  model: string;
  context: number | undefined;
  baseUrl: string;
  /** Pumas refuses requests meant for an instance that has since been replaced. */
  headers: Readonly<Record<string, string>>;
}>;

/** Finds the running library and the model to use, or explains what is missing. */
export async function findModel(agent: AgentConfig): Promise<Served> {
  const rpc = agent.pumas_rpc ?? (await locate("pumas-rpc")) ?? INSTALLED;
  if (!(await locate(rpc))) throw unavailable(`Pumas Library is not installed: ${rpc} does not exist`);
  const library = agent.library ?? (await findLibrary(rpc));
  const found = await ask(rpc, ["--describe-local-http", "--launcher-root", library], descriptionSchema);
  const { package_version: version, schemas } = found.build_info;
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < MINIMUM[0] || (major === MINIMUM[0] && minor < MINIMUM[1]))
    throw unavailable(`Pumas Library ${version} is running, but 0.9.0 or newer is needed`);
  if (!schemas.some(({ name, version }) => name === "pumas.http-admission-fence" && version === 1))
    throw unavailable(`Pumas Library ${version} does not offer the local HTTP contract Passeur uses`);

  const baseUrl = `${found.endpoint.replace(/\/$/, "")}/v1`;
  const headers = {
    "Pumas-Instance-Generation": found.instance.generation,
    "Pumas-Service-Generation": found.service_generation,
  };
  let models: z.infer<typeof modelsSchema>;
  try {
    const response = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
    models = modelsSchema.parse(await response.json());
  } catch (error) {
    throw unavailable(`Pumas Library did not list its models: ${(error as Error).message}`);
  }

  const serve = ({ id, context_length }: z.infer<typeof modelsSchema>["data"][number]): Served => ({
    model: id,
    context: context_length,
    baseUrl,
    headers,
  });
  if (agent.model) {
    const model = models.data.find(({ id }) => id === agent.model);
    const reason = models.unavailable?.find(({ id }) => id === agent.model)?.reason;
    if (!model)
      throw unavailable(`Pumas Library is not serving ${agent.model}${reason ? `: ${reason}` : ""}`);
    if (model.tool_calls?.state === "unavailable")
      throw unavailable(
        `${model.id} cannot call tools here: ${model.tool_calls.detail ?? "no parser for it"}`,
      );
    return serve(model);
  }
  const usable = models.data.filter(
    ({ capabilities, tool_calls }) => capabilities?.includes("chat") && tool_calls?.state !== "unavailable",
  );
  const [only, ...others] = usable;
  if (only && others.length === 0) return serve(only);
  throw unavailable(
    only
      ? `Pumas Library serves several chat models; set "model" to one of: ${usable.map(({ id }) => id).join(", ")}`
      : "Pumas Library is running but serves no chat model that can call tools. Load one, then respond.",
  );
}

export const pumas: Adapter = {
  ...opencode,
  async check(agent) {
    const { model, baseUrl } = await findModel(agent);
    return `${model} at ${baseUrl}`;
  },
  async launch(turn, agent) {
    const { model, context, baseUrl, headers } = await findModel(agent);
    const definition = {
      name: "Pumas Library",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: baseUrl, apiKey: "pumas-local" },
      headers,
      models: {
        [model]: {
          name: model,
          ...(context ? { limit: { context, output: Math.min(32_000, Math.floor(context / 4)) } } : {}),
        },
      },
    };
    const launch = await launchOpencode(turn, agent, { id: "passeur-pumas", model, definition });
    // The model is on this machine; a configured proxy cannot reach it.
    const direct = [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1"].filter(Boolean).join(",");
    return { ...launch, env: { ...launch.env, NO_PROXY: direct, no_proxy: direct } };
  },
};
