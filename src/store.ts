/**
 * Durable tasks. The database is the only coordinator between callers, runners and the CLI, so every
 * rule that involves more than one of them is a transaction here.
 */
import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { PasseurError } from "./errors.ts";
import { privateDirectory } from "./paths.ts";

const KEEP_CHECKS_MS = 30 * 24 * 3_600_000;
const SCHEMA_VERSION = 4;
const CHECKS = `
  CREATE TABLE checks (
    repo TEXT NOT NULL,
    tree TEXT NOT NULL,             -- the files that were checked
    recipe TEXT NOT NULL,           -- the commands that checked them
    outcome TEXT NOT NULL CHECK (outcome IN ('passed', 'failed', 'confirmed', 'unstable')),
    detail TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (repo, tree, recipe)
  ) STRICT;
`;
const SCHEMA = `
  ${CHECKS}
  CREATE TABLE clock (seq INTEGER NOT NULL);
  INSERT INTO clock VALUES (0);
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,             -- canonical Git common directory
    title TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('implement', 'review')),
    agent TEXT NOT NULL,
    base TEXT NOT NULL,             -- commit the task's own changes start from
    target TEXT,                    -- branch the caller means to merge into
    branch TEXT NOT NULL,
    worktree TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','running','done','failed','cancelled','lost','closed')),
    turn INTEGER NOT NULL DEFAULT 1,
    prompt TEXT NOT NULL,           -- input of the current turn
    session TEXT,                   -- the agent's own session, once known
    prepared INTEGER NOT NULL DEFAULT 0, -- whether the repository's setup has run in the worktree
    wants_update INTEGER NOT NULL DEFAULT 0, -- whether the turn begins by merging the target into the worktree
    merging TEXT,                   -- a merge of the target whose conflicts the agent is to resolve, as JSON
    ended INTEGER,                  -- clock value when the agent finished the turn, which is then checked
    check_note TEXT,                -- what checking the finished turn showed
    message TEXT,                   -- the agent's last message, or why there is none
    head TEXT,                      -- latest snapshot, including unfinished work
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    runner TEXT,                    -- process identity while queued or running
    overlap_note TEXT,              -- why collision warnings are incomplete, if they are
    disposition TEXT CHECK (disposition IN ('integrated', 'archived')),
    created_at INTEGER NOT NULL,
    queued_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL,
    seq INTEGER NOT NULL            -- clock value of the last state change
  ) STRICT;
  CREATE INDEX tasks_by_repo ON tasks (repo, state);
  CREATE TABLE overlaps (
    repo TEXT NOT NULL,
    a TEXT NOT NULL,                -- task id
    b TEXT NOT NULL,                -- task id, or the target branch ref
    fingerprint TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    symbol TEXT,
    detail TEXT NOT NULL,
    seq INTEGER NOT NULL,           -- clock value when first seen
    PRIMARY KEY (a, b, fingerprint)
  ) STRICT;
`;

/** What brings a database from each version to the next, starting with version 1. */
const MIGRATIONS = [
  "ALTER TABLE tasks ADD COLUMN prepared INTEGER NOT NULL DEFAULT 0;",
  `ALTER TABLE tasks ADD COLUMN wants_update INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN merging TEXT;`,
  `ALTER TABLE tasks ADD COLUMN ended INTEGER;
   ALTER TABLE tasks ADD COLUMN check_note TEXT;
   ${CHECKS}`,
];

export type TaskState = "queued" | "running" | "done" | "failed" | "cancelled" | "lost" | "closed";
export type Outcome = "done" | "failed" | "cancelled" | "lost";
export type Mode = "implement" | "review";

export type Task = Readonly<{
  id: string;
  repo: string;
  title: string;
  mode: Mode;
  agent: string;
  base: string;
  target: string | null;
  branch: string;
  worktree: string;
  state: TaskState;
  turn: number;
  prompt: string;
  session: string | null;
  prepared: number;
  wants_update: number;
  merging: string | null;
  ended: number | null;
  check_note: string | null;
  message: string | null;
  head: string | null;
  cancel_requested: number;
  runner: string | null;
  overlap_note: string | null;
  disposition: "integrated" | "archived" | null;
  created_at: number;
  queued_at: number;
  changed_at: number;
  seq: number;
}>;

export type NewTask = Pick<
  Task,
  "id" | "repo" | "title" | "mode" | "agent" | "base" | "target" | "branch" | "worktree" | "prompt"
>;

export type OverlapFinding = Readonly<{
  kind: string;
  path: string;
  symbol: string | null;
  detail: string;
}>;
/**
 * "confirmed" is a merge that failed twice, the second time from nothing, and between runs in which one side passed.
 * "unstable" means that the same files both failed and passed.
 */
export type CheckResult = Readonly<{
  outcome: "passed" | "failed" | "confirmed" | "unstable";
  detail: string;
}>;
/** One side of a comparison: a task, or a branch by its full name, and the commit compared. */
export type ComparedTip = Readonly<{ id: string; head: string }>;
export type Overlap = OverlapFinding & Readonly<{ a: string; b: string; seq: number }>;

export const isActive = (task: Task): boolean => task.state === "queued" || task.state === "running";

export class Store {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(path: string) {
    privateDirectory(dirname(path));
    this.#db = new DatabaseSync(path, { timeout: 5_000 });
    chmodSync(path, 0o600);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    this.#transaction(() => {
      const version = Number(this.#db.prepare("PRAGMA user_version").get()?.user_version);
      if (version === SCHEMA_VERSION) return;
      if (version > SCHEMA_VERSION) {
        throw new PasseurError(
          "unsupported",
          `${path} has schema ${version}; this version needs ${SCHEMA_VERSION}`,
        );
      }
      const steps = version === 0 ? [SCHEMA] : MIGRATIONS.slice(version - 1);
      this.#db.exec(`${steps.join("\n")} PRAGMA user_version = ${SCHEMA_VERSION};`);
    });
  }

  close(): void {
    this.#statements.clear();
    this.#db.close();
  }

  #sql(text: string): StatementSync {
    let statement = this.#statements.get(text);
    if (!statement) {
      statement = this.#db.prepare(text);
      this.#statements.set(text, statement);
    }
    return statement;
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Orders everything a caller can wait for. Call inside a transaction. */
  #tick(): number {
    return Number(this.#sql("UPDATE clock SET seq = seq + 1 RETURNING seq").get()?.seq);
  }

  clock(): number {
    return Number(this.#sql("SELECT seq FROM clock").get()?.seq);
  }

  /** Applies `changes` if `condition` still holds, and reports whether it did. */
  #change(id: string, condition: string, conditionValues: SQLInputValue[], changes: Partial<Task>): boolean {
    const entries = Object.entries({ ...changes, changed_at: Date.now(), seq: this.#tick() });
    const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
    const result = this.#sql(`UPDATE tasks SET ${assignments} WHERE id = ? AND ${condition}`).run(
      ...entries.map(([, value]) => value),
      id,
      ...conditionValues,
    );
    return result.changes === 1;
  }

  create(task: NewTask): Task {
    return this.#transaction(() => {
      const now = Date.now();
      const row = {
        ...task,
        state: "queued",
        created_at: now,
        queued_at: now,
        changed_at: now,
        seq: this.#tick(),
      };
      const columns = Object.keys(row);
      this.#sql(
        `INSERT INTO tasks (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...Object.values(row));
      return this.get(task.id);
    });
  }

  find(id: string): Task | undefined {
    return this.#sql("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined;
  }

  get(id: string): Task {
    const task = this.find(id);
    if (!task) throw new PasseurError("invalid", `No task ${id}`);
    return task;
  }

  /** Every task in a repository that has not been finalized, oldest first. */
  open(repo: string): Task[] {
    return this.#sql("SELECT * FROM tasks WHERE repo = ? AND state <> 'closed' ORDER BY created_at, id").all(
      repo,
    ) as Task[];
  }

  /** Queued and running tasks of every repository, which share one limit. */
  active(): Task[] {
    return this.#sql(
      "SELECT * FROM tasks WHERE state IN ('queued', 'running') ORDER BY queued_at, id",
    ).all() as Task[];
  }

  setRunner(id: string, runner: string): boolean {
    return (
      this.#sql("UPDATE tasks SET runner = ? WHERE id = ? AND state = 'queued' AND runner IS NULL").run(
        runner,
        id,
      ).changes === 1
    );
  }

  /** Starts the runner's task if a slot is free and no older task is waiting for it. */
  claim(id: string, runner: string, limit: number): boolean {
    return this.#transaction(() => {
      const running = Number(this.#sql("SELECT count(*) AS n FROM tasks WHERE state = 'running'").get()?.n);
      if (running >= limit) return false;
      const next = this.#sql(
        "SELECT id FROM tasks WHERE state = 'queued' AND cancel_requested = 0 ORDER BY queued_at, id LIMIT ?",
      ).all(limit - running);
      if (!next.some((row) => row.id === id)) return false;
      return this.#change(id, "state = 'queued' AND runner = ?", [runner], { state: "running" });
    });
  }

  /** Records progress. Only the runner that owns the task may, and only while it does. */
  progress(
    id: string,
    runner: string,
    changes: Partial<
      Pick<Task, "session" | "head" | "base" | "prepared" | "wants_update" | "merging" | "check_note">
    >,
  ): boolean {
    const entries = Object.entries(changes);
    const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
    return (
      this.#sql(`UPDATE tasks SET ${assignments} WHERE id = ? AND runner = ?`).run(
        ...entries.map(([, value]) => value),
        id,
        runner,
      ).changes === 1
    );
  }

  /** Records that the agent finished its turn. The task keeps running until its work has been checked. */
  endTurn(id: string, runner: string, message: string): boolean {
    return this.#transaction(
      () =>
        this.#sql("UPDATE tasks SET message = ?, ended = ? WHERE id = ? AND runner = ?").run(
          message,
          this.#tick(),
          id,
          runner,
        ).changes === 1,
    );
  }

  /** Ends the turn. False means another process already did. */
  settle(id: string, runner: string, outcome: Outcome, message: string, head?: string): boolean {
    return this.#transaction(() =>
      this.#change(id, "state IN ('queued', 'running') AND runner = ?", [runner], {
        state: outcome,
        message,
        runner: null,
        cancel_requested: 0,
        ...(head ? { head } : {}),
      }),
    );
  }

  /** Lets one recovering process take over from a runner it found dead. */
  takeOver(id: string, deadRunner: string | null, runner: string): boolean {
    return (
      this.#sql(
        "UPDATE tasks SET runner = ? WHERE id = ? AND state IN ('queued', 'running') AND runner IS ?",
      ).run(runner, id, deadRunner).changes === 1
    );
  }

  requestCancel(id: string): boolean {
    return (
      this.#sql("UPDATE tasks SET cancel_requested = 1 WHERE id = ? AND state IN ('queued', 'running')").run(
        id,
      ).changes === 1
    );
  }

  /** Starts another turn of a settled task. An agent that never got a session has not seen the original request. */
  requeue(id: string, prompt: string, update = false): Task {
    return this.#transaction(() => {
      const task = this.get(id);
      const settled = "state IN ('done', 'failed', 'cancelled', 'lost')";
      if (
        !this.#change(id, settled, [], {
          state: "queued",
          prompt: task.session ? prompt : `${task.prompt}\n\n${prompt}`,
          wants_update: update ? 1 : 0,
          ended: null,
          check_note: null,
          turn: task.turn + 1,
          queued_at: Date.now(),
        })
      ) {
        throw new PasseurError("conflict", `Task ${id} is ${task.state}`);
      }
      return this.get(id);
    });
  }

  finalize(seen: Task, disposition: "integrated" | "archived", head: string | null): void {
    const { id } = seen;
    this.#transaction(() => {
      const unchanged = "state = ? AND head IS ? AND turn = ?";
      if (
        !this.#change(id, unchanged, [seen.state, seen.head, seen.turn], {
          state: "closed",
          disposition,
          head,
        })
      ) {
        throw new PasseurError("conflict", `Task ${id} changed while it was being finalized`);
      }
      this.#sql("DELETE FROM overlaps WHERE a = ? OR b = ?").run(id, id);
    });
  }

  /** Replaces what is known about a pair of tasks, or a task and a branch. Findings that persist keep their original position. */
  recordOverlaps(repo: string, a: ComparedTip, b: ComparedTip, findings: readonly OverlapFinding[]): void {
    this.#transaction(() => {
      for (const { id, head } of [a, b]) {
        const task = this.find(id);
        // Whoever moved the task on, or closed it, compares it again; this result is out of date.
        if (task && (task.head !== head || task.state === "closed")) return;
      }
      const known = new Set(
        this.#sql("SELECT fingerprint FROM overlaps WHERE a = ? AND b = ?")
          .all(a.id, b.id)
          .map((row) => String(row.fingerprint)),
      );
      const current = new Map(findings.map((f) => [JSON.stringify([f.kind, f.path, f.symbol]), f]));
      for (const fingerprint of known) {
        if (!current.has(fingerprint)) {
          this.#sql("DELETE FROM overlaps WHERE a = ? AND b = ? AND fingerprint = ?").run(
            a.id,
            b.id,
            fingerprint,
          );
        }
      }
      for (const [fingerprint, f] of current) {
        if (known.has(fingerprint)) {
          this.#sql("UPDATE overlaps SET detail = ? WHERE a = ? AND b = ? AND fingerprint = ?").run(
            f.detail,
            a.id,
            b.id,
            fingerprint,
          );
        } else {
          this.#sql("INSERT INTO overlaps VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            repo,
            a.id,
            b.id,
            fingerprint,
            f.kind,
            f.path,
            f.symbol,
            f.detail,
            this.#tick(),
          );
        }
      }
    });
  }

  checkResult(repo: string, tree: string, recipe: string): CheckResult | undefined {
    return this.#sql("SELECT outcome, detail FROM checks WHERE repo = ? AND tree = ? AND recipe = ?").get(
      repo,
      tree,
      recipe,
    ) as CheckResult | undefined;
  }

  recordCheck(repo: string, tree: string, recipe: string, { outcome, detail }: CheckResult): void {
    const now = Date.now();
    this.#transaction(() => {
      this.#sql("DELETE FROM checks WHERE checked_at < ?").run(now - KEEP_CHECKS_MS);
      this.#sql("INSERT OR REPLACE INTO checks VALUES (?, ?, ?, ?, ?, ?)").run(
        repo,
        tree,
        recipe,
        outcome,
        detail,
        now,
      );
    });
  }

  noteOverlapLimits(id: string, note: string | null): void {
    this.#sql("UPDATE tasks SET overlap_note = ? WHERE id = ?").run(note, id);
  }

  overlaps(repo: string): Overlap[] {
    return this.#sql(
      "SELECT a, b, kind, path, symbol, detail, seq FROM overlaps WHERE repo = ? ORDER BY seq",
    ).all(repo) as Overlap[];
  }
}
