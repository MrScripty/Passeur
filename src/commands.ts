/** Runs a command the user configured for a repository: confined, for a limited time, leaving nothing behind. */
import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { locate } from "./config.ts";
import { PasseurError } from "./errors.ts";
import { stopTask, TASK_VARIABLE } from "./processes.ts";
import { type Confinement, confine, loginEnvironment } from "./sandbox.ts";

const POLL_MS = 250;
const MAX_TAIL = 4_000;

export type Run = Readonly<{
  command: string;
  directory: string;
  confinement: Confinement;
  /** Task the command's processes belong to, so that they are found and stopped like an agent's. */
  taskId: string;
  /** File that receives all output. */
  log: string;
  limitMs: number;
  graceMs: number;
  isCancelled: () => boolean;
}>;

export type Ended = Readonly<{
  how: "passed" | "failed" | "cancelled" | "timeout";
  /** What happened, for "failed" and "timeout". */
  reason: string;
  /** End of the output. */
  tail: string;
}>;

/** Throws if the command cannot be run, or cannot be stopped. */
export async function runCommand(run: Run): Promise<Ended> {
  const [bwrap, bash] = await Promise.all(["bwrap", "bash"].map(locate));
  if (!bwrap || !bash)
    throw new PasseurError("unavailable", `Running \`${run.command}\` needs bwrap and bash`);
  const log = await open(run.log, "w+", 0o600);
  try {
    const child = spawn(bwrap, [...confine(run.confinement), bash, "-c", run.command], {
      cwd: run.directory,
      // Tools that would watch files or ask something do neither when CI is set.
      env: { ...loginEnvironment(), CI: "true", [TASK_VARIABLE]: run.taskId },
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
    });
    let exit: { ok: boolean; reason: string } | undefined;
    child.once("error", (error) => {
      exit ??= { ok: false, reason: `could not start: ${error.message}` };
    });
    child.once("exit", (code, signal) => {
      exit ??= { ok: code === 0, reason: signal ? `was killed by ${signal}` : `exited with code ${code}` };
    });
    const deadline = Date.now() + run.limitMs;
    let how: Ended["how"] | undefined;
    while (!exit && !how) {
      await sleep(POLL_MS);
      if (run.isCancelled()) how = "cancelled";
      else if (Date.now() > deadline) how = "timeout";
    }
    const remaining = await stopTask(run.taskId, run.graceMs);
    if (remaining.length > 0) {
      const pids = remaining.join(", ");
      throw new PasseurError("conflict", `Processes of \`${run.command}\` could not be stopped: ${pids}`);
    }
    const { size } = await log.stat();
    const { buffer, bytesRead } = await log.read(
      Buffer.alloc(MAX_TAIL),
      0,
      MAX_TAIL,
      Math.max(0, size - MAX_TAIL),
    );
    const tail = buffer.toString("utf8", 0, bytesRead).trim();
    if (how) return { how, reason: `did not end within ${run.limitMs / 60_000} minutes`, tail };
    return { how: exit?.ok ? "passed" : "failed", reason: exit?.reason ?? "", tail };
  } finally {
    await log.close();
  }
}
