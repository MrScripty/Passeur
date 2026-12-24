/**
 * Runs the repository's own check on finished work: merged with its target, and with other finished work. Work that
 * passes alone and fails once merged does not fit together, whatever the languages are and whoever wrote it.
 */
import { dirname, join } from "node:path";
import { type Ended, runCommand } from "./commands.ts";
import type { Config, RepositoryConfig } from "./config.ts";
import * as git from "./git.ts";
import { paths, privateDirectory } from "./paths.ts";
import type { CheckResult, OverlapFinding, Store, Task } from "./store.ts";

const MAX_PAIRS = 5;
const MAX_DETAIL = 1_500;

/** What a result depends on besides the files. */
const recipe = ({ setup, check, check_network }: RepositoryConfig) =>
  JSON.stringify([setup, check, check_network]);

/** Where a task's work is checked. The name also tells Git's record of it from those of the tasks. */
const checkoutOf = (task: Task) => join(dirname(task.worktree), `check-${task.id}`);

export const removeCheckout = (task: Task): Promise<void> => git.removeCheckout(task.repo, checkoutOf(task));

const nameOf = (task: Task) => `"${task.title}"`;
const quoted = (output: string) => (output ? `\n\n${output}` : "");

/** What the results so far show about two lines of work: that each passes alone and they fail once merged. */
export async function brokenMerge(
  store: Store,
  repo: string,
  settings: RepositoryConfig,
  a: Readonly<{ head: string; name: string }>,
  b: Readonly<{ head: string; name: string }>,
): Promise<OverlapFinding[]> {
  const { tree, conflicts } = await git.mergeTrees(repo, a.head, b.head);
  if (conflicts.length > 0) return [];
  const find = (of: string) => store.checkResult(repo, of, recipe(settings));
  const merged = find(tree);
  if (merged?.outcome !== "confirmed") return [];
  for (const { head } of [a, b]) {
    if (find(await git.treeOf(repo, head))?.outcome !== "passed") return [];
  }
  const detail = `${a.name} and ${b.name} each pass \`${settings.check}\`, but merged they fail it: ${merged.detail}`;
  return [{ kind: "broken-merge", path: "", symbol: null, detail }];
}

/** The check could not be run, or not to its end, so that nothing is known. */
class Unknown extends Error {}

class Checker {
  readonly #store: Store;
  readonly #task: Task;
  readonly #config: Config;
  readonly #settings: RepositoryConfig & { check: string };
  #runs = 0;

  constructor(store: Store, task: Task, config: Config, settings: RepositoryConfig & { check: string }) {
    this.#store = store;
    this.#task = task;
    this.#config = config;
    this.#settings = settings;
  }

  async #command(command: string, checkout: string, network: boolean, also: string[] = []): Promise<Ended> {
    const { id, repo, turn } = this.#task;
    const ended = await runCommand({
      command,
      directory: checkout,
      confinement: { writable: [checkout, ...also], readOnly: [repo], network },
      taskId: id,
      log: join(privateDirectory(paths.logs(id)), `turn-${turn}.check-${++this.#runs}`),
      limitMs: this.#settings.max_minutes * 60_000,
      graceMs: this.#config.stop_grace_seconds * 1_000,
      isCancelled: () => this.#store.get(id).cancel_requested === 1,
    });
    if (ended.how === "cancelled") throw new Unknown("it was cancelled");
    if (ended.how === "timeout") throw new Unknown(`\`${command}\` ${ended.reason}`);
    return ended;
  }

  /** Runs setup and the check on a tree. `pristine` also discards what earlier runs built. */
  async #run(tree: string, pristine: boolean): Promise<CheckResult> {
    const { repo } = this.#task;
    const { setup, setup_writes, check, check_network } = this.#settings;
    const checkout = checkoutOf(this.#task);
    await git.checkOut(repo, checkout, tree, pristine);
    if (setup) {
      // Often the network's fault, so it says nothing about the work.
      const { how, reason, tail } = await this.#command(setup, checkout, true, setup_writes);
      if (how !== "passed") throw new Unknown(`setup with \`${setup}\` ${reason}.${quoted(tail)}`);
    }
    const { how, reason, tail } = await this.#command(check, checkout, check_network);
    const passed = how === "passed";
    return {
      outcome: passed ? "passed" : "failed",
      detail: passed ? "" : `it ${reason}.${quoted(tail.slice(-MAX_DETAIL))}`,
    };
  }

  find(tree: string): CheckResult | undefined {
    return this.#store.checkResult(this.#task.repo, tree, recipe(this.#settings));
  }

  #record(tree: string, result: CheckResult): CheckResult {
    this.#store.recordCheck(this.#task.repo, tree, recipe(this.#settings), result);
    return result;
  }

  async check(tree: string): Promise<CheckResult> {
    return this.find(tree) ?? this.#record(tree, await this.#run(tree, false));
  }

  /**
   * Checks a merge of two trees that may each be checked alone, to tell whose fault a failure is. A failure of the
   * merge alone is only believed if it happens again from nothing, while one side still passes in the same way.
   */
  async merge(merged: string, a: string, b: string): Promise<"passed" | "unstable" | "broken" | "a" | "b"> {
    const known = this.find(merged);
    const result = known ?? (await this.#run(merged, false));
    if (result.outcome === "passed" || result.outcome === "unstable") {
      if (!known) this.#record(merged, result);
      return result.outcome;
    }
    // One of them may be what was just run.
    if (merged === a || merged === b) this.#record(merged, result);
    if ((await this.check(a)).outcome !== "passed") return "a";
    if ((await this.check(b)).outcome !== "passed") return "b";
    if (result.outcome === "failed") {
      const again = await this.#run(merged, true);
      const isConfirmed = again.outcome === "failed" && (await this.#run(a, true)).outcome === "passed";
      this.#record(merged, { ...again, outcome: isConfirmed ? "confirmed" : "unstable" });
      if (!isConfirmed) return "unstable";
    }
    return "broken";
  }
}

/**
 * Checks a task whose turn has ended, and returns what to tell the caller. Results are stored, for `brokenMerge` to
 * find. Each pair of tasks is checked by the one that ended later.
 */
export async function checkWork(
  store: Store,
  id: string,
  config: Config,
  settings: RepositoryConfig,
): Promise<string | null> {
  const task = store.get(id);
  const { repo, head } = task;
  if (!settings.check || !head || task.merging) return null;
  const command = `\`${settings.check}\``;
  const checker = new Checker(store, task, config, { ...settings, check: settings.check });
  const deadline = Date.now() + settings.max_minutes * 60_000;
  const notes: string[] = [];
  try {
    await removeCheckout(task); // left behind by a check that was killed
    const own = await git.treeOf(repo, head);
    if (own === (await git.treeOf(repo, task.base))) return null; // nothing was changed

    const targetHead = task.target && (await git.refCommit(repo, task.target));
    const merge = targetHead ? await git.mergeTrees(repo, head, targetHead) : undefined;
    if (targetHead && merge && merge.conflicts.length === 0) {
      const target = `${task.target?.replace("refs/heads/", "")} (${targetHead.slice(0, 10)})`;
      const targetTree = await git.treeOf(repo, targetHead);
      const outcome = await checker.merge(merge.tree, own, targetTree);
      const detail = checker.find(outcome === "a" ? own : merge.tree)?.detail ?? "";
      if (outcome === "a") {
        const isOld = (await checker.check(targetTree)).outcome !== "passed";
        return `${command} fails on this work${isOld ? `, and on ${target} as well` : ""}: ${detail}`;
      }
      if (outcome === "b") return `${command} already fails on ${target}, so it cannot judge this work.`;
      if (outcome === "broken") {
        return `${command} passes on this work alone, but fails once it is merged into ${target}. See the warning.`;
      }
      if (outcome === "unstable") {
        return `${command} failed once merged into ${target}, but not reliably, so it cannot judge this work.`;
      }
      notes.push(`${command} passes merged into ${target}.`);
    } else {
      const { outcome, detail } = await checker.check(own);
      if (outcome !== "passed") return `${command} fails on this work: ${detail}`;
      notes.push(`${command} passes on this work alone.`);
    }

    const others = store
      .open(repo)
      .filter((other) => other.id !== id && other.mode === "implement" && other.head && !other.merging)
      // Without `ended`, it was done before there was a check.
      .filter((other) => (other.ended ? other.ended < (task.ended ?? 0) : other.state === "done"))
      .sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0));
    const [passed, unknown]: [string[], string[]] = [[], []];
    for (const [index, other] of others.entries()) {
      if (index >= MAX_PAIRS || Date.now() > deadline) {
        notes.push(`Not checked together with ${others.length - index} other finished tasks.`);
        break;
      }
      const { tree, conflicts } = await git.mergeTrees(repo, head, other.head ?? "");
      if (conflicts.length > 0 || tree === own) continue; // reported already, or nothing to merge
      const outcome = await checker.merge(tree, own, await git.treeOf(repo, other.head ?? ""));
      if (outcome === "passed") passed.push(nameOf(other));
      else if (outcome === "broken")
        notes.push(`It fails once merged with ${nameOf(other)}. See the warning.`);
      else unknown.push(nameOf(other));
    }
    if (passed.length > 0) notes.push(`It also passes merged with ${passed.join(", ")}.`);
    if (unknown.length > 0) notes.push(`It says nothing reliable about merging with ${unknown.join(", ")}.`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    notes.push(`${command} was not run to its end: ${reason}`);
  } finally {
    await removeCheckout(task).catch((error) => {
      notes.push(
        `${checkoutOf(task)} could not be removed: ${error instanceof Error ? error.message : error}`,
      );
    });
  }
  return notes.join(" ");
}
