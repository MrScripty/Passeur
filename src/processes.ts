/**
 * Process identity and stopping, from /proc. A process is identified by boot, PID and start time, so a
 * reused PID is never mistaken for it. Agent processes carry their task's id in their environment, which
 * children inherit, so they can be found after their parent has gone.
 */
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export const TASK_VARIABLE = "PASSEUR_TASK";
const BOOT = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

type Process = Readonly<{ pid: number; parent: number; identity: string }>;

function parse(pid: number, stat: string): Process | undefined {
  // The second field is the program name in parentheses and may itself contain anything.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  if (fields[0] === "Z" || fields[0] === "X") return undefined;
  return { pid, parent: Number(fields[1]), identity: `${BOOT}:${pid}:${fields[19]}` };
}

/** Undefined once the process has exited, including while its parent has yet to collect it. */
export function identify(pid: number): string | undefined {
  try {
    return parse(pid, readFileSync(`/proc/${pid}/stat`, "utf8"))?.identity;
  } catch {
    return undefined;
  }
}

export const SELF: string = identify(process.pid) ?? "unknown";

export function isAlive(identity: string): boolean {
  return identify(Number(identity.split(":")[1])) === identity;
}

/** The task's processes and all their descendants, including any that cleared their environment. */
export async function findTaskProcesses(taskId: string): Promise<Process[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(Number);
  const marker = `\0${TASK_VARIABLE}=${taskId}\0`;
  const found = await Promise.all(
    pids.map(async (pid) => {
      try {
        const process = parse(pid, await readFile(`/proc/${pid}/stat`, "utf8"));
        // Another user's environment cannot be read; its processes are not ours.
        const environment = await readFile(`/proc/${pid}/environ`, "latin1").catch(() => "");
        return process && { process, tagged: `\0${environment}`.includes(marker) };
      } catch {
        return undefined; // exited while being read
      }
    }),
  );
  const all = found.filter((entry) => entry !== undefined);
  const members = new Set(all.filter((entry) => entry.tagged).map((entry) => entry.process.pid));
  for (let size = -1; size !== members.size; ) {
    size = members.size;
    for (const { process } of all) if (members.has(process.parent)) members.add(process.pid);
  }
  return all.map((entry) => entry.process).filter((process) => members.has(process.pid));
}

/** The task this process belongs to, if an agent started it, however indirectly. */
export function enclosingTask(): string | undefined {
  for (let pid = process.pid; pid > 1; ) {
    try {
      const environment = readFileSync(`/proc/${pid}/environ`, "latin1").split("\0");
      const marker = environment.find((entry) => entry.startsWith(`${TASK_VARIABLE}=`));
      if (marker) return marker.slice(TASK_VARIABLE.length + 1);
      pid = parse(pid, readFileSync(`/proc/${pid}/stat`, "utf8"))?.parent ?? 0;
    } catch {
      return undefined; // reached a process of another user
    }
  }
  return undefined;
}

function signal(process: Process, name: NodeJS.Signals): void {
  if (!isAlive(process.identity)) return;
  try {
    globalThis.process.kill(process.pid, name);
  } catch {
    // It exited in between, or is reported below as still running.
  }
}

/** Stops everything belonging to a task. Returns the PIDs that are still running, normally none. */
export async function stopTask(taskId: string, graceMs: number): Promise<number[]> {
  const known = new Map<string, Process>();
  const started = Date.now();
  let asked = new Set<string>();
  for (;;) {
    for (const process of await findTaskProcesses(taskId)) known.set(process.identity, process);
    const alive = [...known.values()].filter((process) => isAlive(process.identity));
    if (alive.length === 0) return [];
    const elapsed = Date.now() - started;
    if (elapsed > graceMs + 5_000) return alive.map((process) => process.pid);
    for (const process of alive) {
      if (elapsed > graceMs) signal(process, "SIGKILL");
      else if (!asked.has(process.identity)) signal(process, "SIGTERM");
    }
    asked = new Set(alive.map((process) => process.identity));
    await sleep(100);
  }
}
