import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import * as git from "../../src/git.ts";
import { paths } from "../../src/paths.ts";
import { isAlive, stopTask } from "../../src/processes.ts";
import { startRunner } from "../../src/runner.ts";
import { type Mode, Store, type Task } from "../../src/store.ts";
import { createRepo, temporary } from "./repo.ts";

export const FAKE_AGENT: string = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));

export async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  timeoutMs = 20_000,
): Promise<NonNullable<T>> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(50)) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Points this process, and every process it starts, at temporary state and a fake agent. */
export async function isolate(t: TestContext, config: Record<string, unknown> = {}) {
  const home = temporary(t);
  const saved = { ...process.env };
  process.env.XDG_CONFIG_HOME = join(home, "config");
  process.env.XDG_STATE_HOME = join(home, "state");
  const root = createRepo(home, { "a.txt": "one\n" });
  mkdirSync(join(home, "config", "passeur"), { recursive: true });
  const fake = { type: "codex", program: FAKE_AGENT };
  writeFileSync(paths.config(), JSON.stringify({ stop_grace_seconds: 1, agents: { fake }, ...config }));
  const store = new Store(paths.database());
  const repository = await git.openRepository(root);
  const ids: string[] = [];
  t.after(async () => {
    for (const id of ids) {
      const runner = store.find(id)?.runner;
      if (runner && isAlive(runner)) process.kill(Number(runner.split(":")[1]), "SIGKILL");
      await stopTask(id, 0);
    }
    store.close();
    process.env = saved;
  });

  async function start(prompt: string, options: { mode?: Mode; agent?: string } = {}): Promise<string> {
    const id = randomUUID();
    const worktree = join(paths.worktrees(), git.repositoryKey(repository.id), id);
    const base = await git.resolveCommit(repository.id, "main");
    const branch = `passeur/${id}`;
    await git.addWorktree(repository.id, worktree, branch, base);
    const { mode = "implement", agent = "fake" } = options;
    const target = "refs/heads/main";
    store.create({
      id,
      repo: repository.id,
      title: "Test task",
      mode,
      agent,
      base,
      target,
      branch,
      worktree,
      prompt,
    });
    ids.push(id);
    await startRunner(id);
    return id;
  }
  const settled = (id: string): Promise<Task> =>
    until(`task ${id} to settle`, () => {
      const task = store.get(id);
      return task.state === "queued" || task.state === "running" ? undefined : task;
    });
  /** For tasks started by other means, so that nothing outlives a failed test. */
  const track = (id: string) => ids.push(id);
  return { home, root, repository, store, start, settled, track };
}
