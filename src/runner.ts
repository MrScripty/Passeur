/** Runs one turn of a task in its own process, and cleans up after runners that died. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { adapters, firstPrompt, programOf } from "./agents.ts";
import { checkWork, removeCheckout } from "./checks.ts";
import { runCommand } from "./commands.ts";
import { type Config, loadConfig, type RepositoryConfig, repositoryConfig } from "./config.ts";
import * as git from "./git.ts";
import { refreshOverlaps } from "./overlap/refresh.ts";
import { paths, privateDirectory } from "./paths.ts";
import { isAlive, SELF, stopTask, TASK_VARIABLE } from "./processes.ts";
import { loginEnvironment } from "./sandbox.ts";
import type { Outcome, Store, Task } from "./store.ts";

const POLL_MS = 250;
const RECOVERY_MS = 5_000;
const START_LIMIT_MS = 60_000;
const MAX_LOG_BYTES = 50_000_000;
const MAX_MESSAGE = 100_000;

type Ending = Readonly<{ outcome: Outcome; message: string }>;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Starts a detached process for a queued task. It outlives this one. */
export async function startRunner(taskId: string): Promise<void> {
  const cli = fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "./cli.ts" : "./cli.js", import.meta.url),
  );
  const log = await open(join(privateDirectory(paths.logs(taskId)), "runner.log"), "a", 0o600);
  try {
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", cli, "run-task", taskId],
      {
        cwd: "/",
        detached: true,
        stdio: ["ignore", log.fd, log.fd],
      },
    );
    await once(child, "spawn");
    child.unref();
  } finally {
    await log.close();
  }
}

/** Runs the agent once and returns when it and everything it started have stopped. */
async function runAgent(
  store: Store,
  task: Task,
  config: Config,
  repository: RepositoryConfig | undefined,
  news: string | undefined,
  watch: () => void,
): Promise<Ending> {
  const agent = config.agents[task.agent];
  if (!agent) return { outcome: "failed", message: `Agent "${task.agent}" is no longer configured.` };
  const adapter = adapters[agent.type];
  const graceMs = config.stop_grace_seconds * 1_000;
  const directory = privateDirectory(paths.logs(task.id));
  const file = join(directory, `turn-${task.turn}`);
  const message = news ? `${news}\n\n${task.prompt}` : task.prompt;
  const prompt = task.session ? message : firstPrompt(task.mode, message, repository);
  await writeFile(`${file}.prompt`, prompt, { mode: 0o600 });

  const input = await open(`${file}.prompt`, "r");
  const errors = await open(`${file}.stderr`, "w+", 0o600);
  const events = createWriteStream(`${file}.jsonl`, { mode: 0o600 });
  events.on("error", (error) => console.error(`event log: ${error.message}`)); // only a record
  try {
    const turn = {
      worktree: task.worktree,
      mode: task.mode,
      promptFile: `${file}.prompt`,
      directory,
      session: task.session,
    };
    const { program = programOf(agent), args, env } = await adapter.launch(turn, agent);
    const child = spawn(program, args, {
      cwd: task.worktree,
      env: { ...loginEnvironment(agent.env), ...env, [TASK_VARIABLE]: task.id },
      detached: true,
      stdio: [input.fd, "pipe", errors.fd],
    });

    let said = "";
    let end: { ok: boolean; reason?: string } | undefined;
    let endedAt = 0;
    let exited: string | undefined;
    child.once("error", (error) => {
      exited ??= `could not start: ${error.message}`;
    });
    child.once("exit", (code, signal) => {
      exited ??= signal ? `was killed by ${signal}` : `exited with code ${code}`;
    });
    const output = child.stdout;
    if (!output) throw new Error("The agent has no output");
    createInterface({ input: output }).on("line", (line) => {
      if (events.bytesWritten < MAX_LOG_BYTES) events.write(`${line}\n`);
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return; // not an event
      }
      for (const event of adapter.read(value)) {
        if (event.kind === "session") {
          if (!task.session) store.progress(task.id, SELF, { session: event.id });
        } else if (event.kind === "message") said = event.text.slice(0, MAX_MESSAGE);
        else if (event.kind === "working") {
          end = undefined;
          endedAt = 0;
        } else {
          end = event;
          endedAt = Date.now();
        }
      }
    });

    const deadline = Date.now() + config.max_minutes * 60_000;
    let stopped: Ending | undefined;
    while (exited === undefined) {
      await sleep(POLL_MS);
      watch();
      if (endedAt) {
        if (Date.now() > endedAt + graceMs) break; // finished, but something keeps it open
      } else if (store.get(task.id).cancel_requested) {
        stopped = { outcome: "cancelled", message: "Cancelled." };
        break;
      } else if (Date.now() > deadline) {
        stopped = { outcome: "failed", message: `Stopped after ${config.max_minutes} minutes.` };
        break;
      }
    }
    const remaining = await stopTask(task.id, graceMs);
    if (remaining.length > 0) {
      return {
        outcome: "lost",
        message: `These processes could not be stopped and may still change files: ${remaining.join(", ")}.`,
      };
    }
    await Promise.race([output.closed || once(output, "close"), sleep(1_000)]);

    if (stopped) return { ...stopped, message: [stopped.message, said].filter(Boolean).join("\n\n") };
    if (end?.ok) return { outcome: "done", message: said };
    const { buffer, bytesRead } = await errors.read(
      Buffer.alloc(2_000),
      0,
      2_000,
      Math.max(0, (await errors.stat()).size - 2_000),
    );
    const reason = end?.reason ?? `${programOf(agent)} ${exited} without finishing the turn.`;
    const details = [reason, said, buffer.toString("utf8", 0, bytesRead).trim()];
    return { outcome: "failed", message: details.filter(Boolean).join("\n\n") };
  } finally {
    events.end();
    await Promise.all([input.close(), errors.close()]);
  }
}

/** The merge a task's agent is resolving. */
export const mergeOf = (task: Task): git.Merge | undefined =>
  task.merging ? (JSON.parse(task.merging) as git.Merge) : undefined;

const some = (paths: readonly string[]) =>
  `${paths.slice(0, 20).join(", ")}${paths.length > 20 ? ` and ${paths.length - 20} more` : ""}`;

/**
 * Merges the target branch into the worktree if the turn is to begin with that. Returns what to tell the agent,
 * or why it cannot start.
 */
async function bringIn(store: Store, task: Task): Promise<string | Ending | undefined> {
  const name = task.target?.replace("refs/heads/", "");
  const resolve = (paths: readonly string[]) =>
    `${name} is being merged into your worktree, and Git could not merge these files: ${paths.join(", ")}. Each conflict
is marked with <<<<<<<, ======= and >>>>>>>, with your side above and that of ${name} below. Edit the files so that
both changes survive and no marker is left. You do not need to run Git for this.`;
  const earlier = mergeOf(task);
  if (earlier) return resolve(earlier.paths);
  if (!task.wants_update || !task.target) return undefined;
  try {
    const commit = await git.resolveCommit(task.repo, task.target);
    const summary = `Merge ${name} into ${task.title}\n\nPasseur-Task: ${task.id}`;
    const merged = await git.mergeInto(task.repo, task.worktree, task.branch, commit, summary);
    if (!merged) return undefined;
    const { head, files, conflicts } = merged;
    if (conflicts.length > 0) {
      store.progress(task.id, SELF, {
        head,
        prepared: 0,
        merging: JSON.stringify({ commit, paths: conflicts }),
      });
      return resolve(conflicts);
    }
    store.progress(task.id, SELF, { head, prepared: 0, base: commit });
    return `${name} has been merged into your worktree since your last turn. It changed ${some(files)}.`;
  } catch (error) {
    const reason = `${name} could not be merged into its worktree: ${describe(error)}`;
    const advice = "Merge it yourself, or respond without `update`.";
    return { outcome: "failed", message: `The agent was not started, because ${reason}. ${advice}` };
  }
}

/** Prepares a worktree with the repository's own command. Returns why the agent cannot start, if it cannot. */
async function setUp(
  store: Store,
  task: Task,
  config: Config,
  { setup: command, setup_writes, max_minutes }: RepositoryConfig,
): Promise<Ending | undefined> {
  // Files with conflict markers may be what the command reads.
  if (!command || task.prepared || task.merging) return undefined;
  const before = await git.snapshotWorktree(task.repo, task.worktree, task.title);
  const { how, reason, tail } = await runCommand({
    command,
    directory: task.worktree,
    confinement: { writable: [task.worktree, ...setup_writes], readOnly: [task.repo], network: true },
    taskId: task.id,
    log: join(privateDirectory(paths.logs(task.id)), `turn-${task.turn}.setup`),
    limitMs: max_minutes * 60_000,
    graceMs: config.stop_grace_seconds * 1_000,
    isCancelled: () => store.get(task.id).cancel_requested === 1,
  });
  // Otherwise what the command left would be committed as the agent's work.
  const after = await git.snapshotWorktree(task.repo, task.worktree, task.title);
  const changed = (await git.changedFiles(task.repo, before.commit, after.commit)).map(({ path }) => path);
  if (changed.length > 0) await git.changeFiles(task.repo, task.worktree, after.commit, before.commit);

  if (how === "cancelled") return { outcome: "cancelled", message: "Cancelled during setup." };
  const problem = (what: string): Ending => ({
    outcome: "failed",
    message: `The agent was not started, because setup with \`${command}\` ${what}`,
  });
  if (how !== "passed") return problem(`${reason}.\n\n${tail}`.trim());
  if (changed.length > 0) {
    const files = changed.slice(0, 20).join(", ");
    return problem(
      `changed files that would be committed: ${files}. Have Git ignore them, or change the command.`,
    );
  }
  store.progress(task.id, SELF, { prepared: 1 });
  return undefined;
}

/** Returns a function, called often, that sometimes snapshots running work and compares it with other work. */
function watcher(store: Store, task: Task, config: Config): { poll(): void; settled(): Promise<void> } {
  let next = Date.now() + config.overlap_seconds * 1_000;
  let running: Promise<void> | undefined;
  const check = async () => {
    try {
      const title = `${task.title} (unfinished)`;
      const { commit } = await git.snapshotWorktree(task.repo, task.worktree, title, mergeOf(task));
      if (commit !== store.get(task.id).head) store.progress(task.id, SELF, { head: commit });
      await refreshOverlaps(store, task.id);
    } catch (error) {
      console.error(`snapshot: ${describe(error)}`); // files may change underneath; the next one may work
    }
    next = Date.now() + config.overlap_seconds * 1_000;
    running = undefined;
  };
  return {
    poll() {
      if (task.mode === "implement" && !running && Date.now() > next) running = check();
    },
    settled: async () => running,
  };
}

/** Commits what the worker left and ends the turn. The work is kept whatever the outcome. */
async function finish(
  store: Store,
  task: Task,
  { outcome, message }: Ending,
  check?: () => Promise<string | null>,
): Promise<void> {
  let head: string | undefined;
  let merged = {};
  const notes: string[] = [];
  try {
    const summary = `${task.title}\n\nPasseur-Task: ${task.id}`;
    const merge = mergeOf(task);
    const result = await git.commitWorktree(task.repo, task.worktree, task.branch, summary, merge);
    head = result.commit;
    if (result.unresolved.length > 0) {
      notes.push(
        `Conflict markers are left in ${some(result.unresolved)}. Until they are resolved, Git will not merge this branch cleanly; respond to continue.`,
      );
    } else if (merge) merged = { base: merge.commit, merging: null };
    if (result.omitted.length > 0) {
      notes.push(`Not committed, still in the worktree: ${result.omitted.slice(0, 20).join(", ")}`);
    }
  } catch (error) {
    notes.push(`The worktree could not be committed: ${describe(error)}`);
    if (outcome === "done") outcome = "failed";
  }
  if (head && store.progress(task.id, SELF, { head, ...merged })) await refreshOverlaps(store, task.id);
  const full = [message, ...notes].filter(Boolean).join("\n\n");
  if (check && outcome === "done" && store.endTurn(task.id, SELF, full)) {
    store.progress(task.id, SELF, { check_note: await check() });
    await refreshOverlaps(store, task.id);
  }
  store.settle(task.id, SELF, outcome, full, head);
}

/** The body of a runner process. */
export async function runTask(store: Store, taskId: string): Promise<void> {
  if (!store.setRunner(taskId, SELF)) return; // settled, or another runner has it
  let nextRecovery = 0;
  try {
    const config = await loadConfig();
    while (!store.claim(taskId, SELF, config.max_running)) {
      const task = store.get(taskId);
      if (task.runner !== SELF) return;
      if (task.cancel_requested) {
        store.settle(taskId, SELF, "cancelled", "Cancelled before it started.");
        return;
      }
      if (Date.now() > nextRecovery) {
        await recover(store); // a dead runner must not hold up the queue
        nextRecovery = Date.now() + RECOVERY_MS;
      }
      await sleep(POLL_MS);
    }
    const news = await bringIn(store, store.get(taskId));
    const task = store.get(taskId);
    if (typeof news === "object") return await finish(store, task, news);
    const repository = await repositoryConfig(config, task.repo);
    const obstacle = repository && (await setUp(store, task, config, repository));
    if (obstacle) return await finish(store, task, obstacle);
    const watch = watcher(store, task, config);
    const ending = await runAgent(store, task, config, repository, news, watch.poll);
    await watch.settled();
    const isChecked = repository?.check && task.mode === "implement";
    const check = isChecked ? () => checkWork(store, taskId, config, repository) : undefined;
    await finish(store, task, ending, check);
  } catch (error) {
    await stopTask(taskId, 5_000);
    await finish(store, store.get(taskId), { outcome: "failed", message: describe(error) });
  }
}

/** Settles tasks whose runner is gone: stops what it left running and keeps its work. */
export async function recover(store: Store): Promise<void> {
  for (const { id, runner, queued_at } of store.active()) {
    const abandoned = runner ? !isAlive(runner) : Date.now() > queued_at + START_LIMIT_MS;
    if (!abandoned || !store.takeOver(id, runner, SELF)) continue;
    const task = store.get(id);
    const remaining = await stopTask(id, 5_000);
    if (task.ended && remaining.length === 0) {
      // The agent had finished, and only the check was interrupted.
      await removeCheckout(task).catch((error) => console.error(`checkout: ${describe(error)}`));
      store.progress(id, SELF, { check_note: "The check was interrupted." });
      store.settle(id, SELF, "done", task.message ?? "");
      continue;
    }
    const message =
      remaining.length > 0
        ? `Its runner stopped unexpectedly, and these processes may still change files: ${remaining.join(", ")}.`
        : "Its runner stopped unexpectedly. The work so far is kept; respond to continue.";
    await finish(store, task, { outcome: "lost", message });
  }
}
