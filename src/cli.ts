#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { loadConfig, locate, programOf } from "./config.ts";
import { PasseurError } from "./errors.ts";
import { gitVersion } from "./git.ts";
import { serve } from "./mcp.ts";
import { wait } from "./operations.ts";
import { paths } from "./paths.ts";
import { runTask } from "./runner.ts";
import { Store } from "./store.ts";
import { VERSION } from "./version.ts";

const USAGE = `usage: passeur <command>

  mcp                 serve the MCP tools on standard input and output
  list [directory]    show open tasks and collision warnings of a repository
  doctor              check this installation
  --version`;

let store: Store | undefined;
/** Opened on first use, so that a client can always connect and be told what is wrong. */
const openStore = () => {
  store ??= new Store(paths.database());
  return store;
};

async function doctor(): Promise<boolean> {
  const checks: [string, () => Promise<string>][] = [
    [
      "git",
      async () => {
        const version = await gitVersion();
        const [major = 0, minor = 0] = version.split(".").map(Number);
        if (major < 2 || (major === 2 && minor < 40))
          throw new Error(`${version}, but 2.40 or newer is needed`);
        return version;
      },
    ],
    ["config", () => loadConfig().then(paths.config)],
    [
      "state",
      async () => {
        openStore().clock();
        return paths.database();
      },
    ],
    [
      "agents",
      async () => {
        const agents = Object.entries((await loadConfig()).agents);
        const found = await Promise.all(
          agents.map(async ([name, agent]) => [name, await locate(programOf(agent))]),
        );
        if (!found.some(([, path]) => path)) throw new Error("no configured agent is installed");
        return found.map(([name, path]) => `${name}: ${path ?? "not installed"}`).join(", ");
      },
    ],
  ];
  let healthy = true;
  for (const [name, check] of checks) {
    try {
      console.log(`ok    ${name}  ${await check()}`);
    } catch (error) {
      healthy = false;
      console.log(`FAIL  ${name}  ${(error as Error).message}`);
    }
  }
  return healthy;
}

async function list(directory: string): Promise<void> {
  const { finished, active, warnings } = await wait(openStore(), { directory, after: 0, timeoutMs: 0 });
  for (const task of [...active, ...finished]) {
    console.log(`${task.state.padEnd(9)}  ${task.task_id}  ${task.agent}  ${task.title}`);
  }
  if (active.length + finished.length === 0) console.log("No open tasks.");
  for (const { kind, path, symbol, detail } of warnings) {
    console.log(`\n${kind}: ${path}${symbol ? ` ${symbol}` : ""}\n  ${detail}`);
  }
}

const [command, argument] = process.argv.slice(2);
try {
  if (command === "--version") console.log(VERSION);
  else if (command === "mcp") await serve(openStore);
  else if (command === "list") await list(argument ?? process.cwd());
  else if (command === "doctor") process.exitCode = (await doctor()) ? 0 : 1;
  else if (command === "run-task" && argument)
    await runTask(openStore(), argument); // started by submit
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof PasseurError ? `passeur: ${error.message}` : error);
  process.exitCode = 1;
}
