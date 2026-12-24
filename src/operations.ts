/** What callers can do. The MCP server and the CLI only present these. */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chooseAgent } from "./agents.ts";
import { removeCheckout } from "./checks.ts";
import { loadConfig } from "./config.ts";
import { PasseurError } from "./errors.ts";
import * as git from "./git.ts";
import { refreshOverlaps } from "./overlap/refresh.ts";
import { paths } from "./paths.ts";
import { enclosingTask, findTaskProcesses } from "./processes.ts";
import { mergeOf, recover, startRunner } from "./runner.ts";
import { isActive, type Mode, type Overlap, type Store, type Task } from "./store.ts";

const POLL_MS = 250;
const CANCEL_WAIT_MS = 30_000;
const BRIEF_MESSAGE = 1_500;
const MAX_FILES = 200;

export type Submission = Readonly<{
  directory: string;
  title: string;
  prompt: string;
  mode: Mode;
  agent?: string | undefined;
  base?: string | undefined;
  target?: string | undefined;
}>;

const branchName = (ref: string) => ref.replace("refs/heads/", "");

const shorten = (text: string) =>
  text.length > BRIEF_MESSAGE ? `${text.slice(0, BRIEF_MESSAGE)}… (see result)` : text;

function brief(task: Task) {
  return {
    task_id: task.id,
    title: task.title,
    state: task.state,
    mode: task.mode,
    agent: task.agent,
    turn: task.turn,
    branch: task.branch,
    ...(task.ended && isActive(task) ? { note: "The agent has finished; its work is being checked." } : {}),
    ...(task.check_note ? { check: shorten(task.check_note) } : {}),
    message: shorten(task.message ?? ""),
  };
}

/** Both sides changed the same thing and Git can merge it. Nothing shows that it is wrong, so no one is woken for it. */
const isShared = ({ kind }: Overlap) => kind === "same-symbol" || kind === "same-file";
const isWarning = (overlap: Overlap) => !isShared(overlap);

function overlaps(
  store: Store,
  repo: string,
  wanted: (overlap: Overlap) => boolean,
  taskId?: string,
  after = 0,
) {
  return store
    .overlaps(repo)
    .filter((overlap) => overlap.seq > after && (!taskId || overlap.a === taskId || overlap.b === taskId))
    .filter(wanted)
    .map(({ a, b, kind, path, symbol, detail }: Overlap) => ({
      kind,
      ...(path ? { path } : {}),
      ...(symbol ? { symbol } : {}),
      detail,
      between: [a, branchName(b)],
    }));
}

function refuseWorkers(): void {
  if (enclosingTask()) throw new PasseurError("conflict", "A delegated agent cannot use Passeur itself");
}

/** A task whose turn has ended and whose processes are gone. */
async function settledTask(store: Store, taskId: string): Promise<Task> {
  const task = store.get(taskId);
  if (isActive(task)) throw new PasseurError("conflict", `Task ${taskId} is still ${task.state}`);
  const running = await findTaskProcesses(taskId);
  if (running.length > 0) {
    const pids = running.map((process) => process.pid).join(", ");
    throw new PasseurError(
      "conflict",
      `Processes of task ${taskId} are still running: ${pids}. Stop them first.`,
    );
  }
  return task;
}

export async function submit(store: Store, request: Submission) {
  refuseWorkers();
  await recover(store);
  const agent = await chooseAgent(await loadConfig(), request.agent);
  const repository = await git.openRepository(request.directory);
  const base = await git.resolveCommit(repository.root, request.base ?? "HEAD");
  const target = request.target ? await git.resolveBranch(repository.id, request.target) : repository.branch;
  const dirty = !request.base && (await git.hasUncommittedChanges(repository.root));

  const id = randomUUID();
  const branch = `passeur/${id}`;
  const worktree = join(paths.worktrees(), git.repositoryKey(repository.id), id);
  await git.addWorktree(repository.id, worktree, branch, base);
  const { title, mode, prompt } = request;
  const task = { id, repo: repository.id, title, mode, agent, base, target, branch, worktree, prompt };
  try {
    store.create(task);
  } catch (error) {
    await git.removeWorktree(repository.id, worktree, branch, base);
    throw error;
  }
  await startRunner(id);
  return {
    ...brief(store.get(id)),
    base,
    target: target && branchName(target),
    cursor: store.clock(),
    ...(dirty
      ? { note: "Uncommitted changes in your checkout are not part of this task's starting point." }
      : {}),
  };
}

/** Returns when a task finishes a turn or a warning appears after `after`, or when time runs out. */
export async function wait(
  store: Store,
  request: Readonly<{ directory: string; taskId?: string | undefined; after: number; timeoutMs: number }>,
  signal?: AbortSignal,
) {
  const repo = request.taskId
    ? store.get(request.taskId).repo
    : (await git.openRepository(request.directory)).id;
  const deadline = Date.now() + request.timeoutMs;
  for (;;) {
    await recover(store);
    const cursor = store.clock();
    const tasks = request.taskId ? [store.get(request.taskId)] : store.open(repo);
    const finished = tasks.filter((task) => !isActive(task) && task.seq > request.after);
    const found = overlaps(store, repo, isWarning, request.taskId, request.after);
    const idle = !tasks.some(isActive);
    if (finished.length > 0 || found.length > 0 || idle || Date.now() >= deadline || signal?.aborted) {
      return {
        cursor,
        finished: finished.map(brief),
        warnings: found,
        active: tasks.filter(isActive).map(brief),
      };
    }
    await sleep(POLL_MS);
  }
}

export async function respond(store: Store, taskId: string, message: string, update = false) {
  refuseWorkers();
  await recover(store);
  const task = await settledTask(store, taskId);
  if (task.state === "closed") throw new PasseurError("conflict", `Task ${taskId} is finalized`);
  if (update && task.mode === "review") {
    throw new PasseurError("invalid", `Task ${taskId} is a review, which cannot change what it reviews`);
  }
  if (update && !task.target) {
    throw new PasseurError("invalid", `Task ${taskId} has no target branch to bring in`);
  }
  store.requeue(taskId, message, update);
  await startRunner(taskId);
  return { ...brief(store.get(taskId)), message: "", cursor: store.clock() };
}

export async function cancel(store: Store, taskId: string) {
  refuseWorkers();
  await recover(store);
  store.get(taskId);
  store.requestCancel(taskId);
  const deadline = Date.now() + CANCEL_WAIT_MS;
  while (isActive(store.get(taskId)) && Date.now() < deadline) {
    await sleep(POLL_MS);
    await recover(store);
  }
  const task = store.get(taskId);
  return {
    ...brief(task),
    ...(isActive(task) ? { note: "It has been asked to stop but has not yet." } : {}),
  };
}

export async function result(store: Store, taskId: string) {
  await recover(store);
  // The target may have moved since the task finished.
  if (!isActive(store.get(taskId))) await refreshOverlaps(store, taskId);
  const task = store.get(taskId);
  const head = task.head ?? task.base;
  const shared = overlaps(store, task.repo, isShared, taskId);
  const [files, commits] = await Promise.all([
    git.changedFiles(task.repo, task.base, head),
    git.countCommits(task.repo, task.base, head),
  ]);
  return {
    ...brief(task),
    ...(task.check_note ? { check: task.check_note } : {}),
    message: task.message,
    base: task.base,
    head,
    target: task.target && branchName(task.target),
    commits,
    files: files.slice(0, MAX_FILES),
    ...(files.length > MAX_FILES ? { files_omitted: files.length - MAX_FILES } : {}),
    warnings: overlaps(store, task.repo, isWarning, taskId),
    ...(shared.length > 0 ? { shared_changes: shared } : {}),
    ...(task.overlap_note ? { warnings_incomplete: task.overlap_note } : {}),
    ...(task.disposition ? { disposition: task.disposition } : {}),
    worktree: task.worktree,
    logs: paths.logs(taskId),
  };
}

/** Closes a task and removes its worktree and branch, once its work is known to be kept elsewhere. */
export async function finalize(
  store: Store,
  taskId: string,
  disposition: "integrated" | "archived",
  into?: string,
) {
  refuseWorkers();
  await recover(store);
  const task = await settledTask(store, taskId);
  if (task.state !== "closed") {
    const branchTip = await git.refCommit(task.repo, `refs/heads/${task.branch}`);
    let head = branchTip ?? task.head ?? task.base;
    if (await git.exists(task.worktree)) {
      const last = await git.commitWorktree(
        task.repo,
        task.worktree,
        task.branch,
        `${task.title}\n\nLeft in the worktree`,
        mergeOf(task),
      );
      if (last.omitted.length > 0) {
        const list = last.omitted.slice(0, 20).join(", ");
        throw new PasseurError(
          "conflict",
          `Git cannot keep these files; move or delete them first: ${list} (${task.worktree})`,
        );
      }
      head = last.commit;
    }
    if (disposition === "archived") await git.archive(task.repo, taskId, head);
    else {
      const target = into ? await git.resolveBranch(task.repo, into) : task.target;
      if (!target) throw new PasseurError("invalid", "Name the branch the work was merged into");
      if (!(await git.isIntegrated(task.repo, head, target))) {
        throw new PasseurError(
          "conflict",
          `${branchName(target)} does not contain all of ${task.branch} (${head}). Merge it, or finalize it as archived.`,
        );
      }
    }
    store.finalize(task, disposition, head);
  }
  // Closing first keeps the task from being resumed while its files go. If this fails, it can be repeated.
  const closed = store.get(taskId);
  await removeCheckout(closed);
  await git.removeWorktree(closed.repo, closed.worktree, closed.branch, closed.head ?? closed.base);
  const kept = closed.disposition === "archived" ? { archive: git.archiveRef(taskId) } : {};
  return {
    task_id: taskId,
    state: closed.state,
    disposition: closed.disposition,
    head: closed.head,
    ...kept,
  };
}
