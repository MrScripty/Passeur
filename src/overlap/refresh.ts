import { brokenMerge } from "../checks.ts";
import { loadConfig, repositoryConfig } from "../config.ts";
import * as git from "../git.ts";
import type { ComparedTip, Store } from "../store.ts";
import { compare } from "./compare.ts";

const MAX_OTHERS = 20;

/**
 * Compares a task's latest snapshot with the branch it is meant for and with every other open task.
 * A failure is recorded as a gap in the warnings and never affects the task.
 */
export async function refreshOverlaps(store: Store, taskId: string): Promise<void> {
  const notes: string[] = [];
  try {
    const task = store.get(taskId);
    if (task.mode === "review" || !task.head || task.state === "closed") return;
    const self = { id: task.id, head: task.head, name: `"${task.title}"` };
    const others: (ComparedTip & { name: string })[] = store
      .open(task.repo)
      .filter((other) => other.id !== task.id && other.mode === "implement")
      .flatMap(({ id, head, title }) => (head ? [{ id, head, name: `"${title}"` }] : []));
    if (others.length > MAX_OTHERS) {
      notes.push(`compared with the ${MAX_OTHERS} newest of ${others.length} other tasks`);
      others.splice(0, others.length - MAX_OTHERS);
    }
    const target = task.target && (await git.refCommit(task.repo, task.target));
    if (task.target && target) {
      others.push({ id: task.target, head: target, name: task.target.replace("refs/heads/", "") });
    }
    const settings = others.length > 0 ? await repositoryConfig(await loadConfig(), task.repo) : undefined;
    for (const other of others) {
      // Either task's runner may do this, so keep the pair in one order.
      const [a, b] = other.id === task.target || self.id < other.id ? [self, other] : [other, self];
      const { findings, note } = await compare(
        task.repo,
        { commit: a.head, name: a.name },
        { commit: b.head, name: b.name },
      );
      const broken = settings?.check ? await brokenMerge(store, task.repo, settings, a, b) : [];
      store.recordOverlaps(task.repo, a, b, [...findings, ...broken]);
      if (note) notes.push(note);
    }
  } catch (error) {
    notes.push(`comparison failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  store.noteOverlapLimits(taskId, [...new Set(notes)].join("; ").slice(0, 2_000) || null);
}
