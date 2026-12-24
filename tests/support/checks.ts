import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TestContext } from "node:test";
import { paths } from "../../src/paths.ts";
import { FAKE_AGENT, isolate } from "./passeur.ts";
import { commit, sh } from "./repo.ts";

/** An isolated repository for which a check is configured. */
export async function checked(t: TestContext, check: string, more: object = {}) {
  const passeur = await isolate(t);
  const { root, store } = passeur;
  commit(root, { "parts/one": "1\n", ".gitignore": "built\n" });
  const agents = { fake: { type: "codex", program: FAKE_AGENT } };
  const configure = (command: string, also: object = {}) =>
    writeFileSync(
      paths.config(),
      JSON.stringify({
        stop_grace_seconds: 1,
        agents,
        repositories: { [root]: { check: command, ...also } },
      }),
    );
  configure(check, more);
  const warnings = (id: string) =>
    store.overlaps(passeur.repository.id).filter(({ a, b }) => a === id || b === id);
  /** Nothing is left of the checks but their results. */
  const assertClean = (id: string) => {
    const { worktree } = store.get(id);
    assert.deepEqual(
      readdirSync(dirname(worktree)).filter((name) => name.startsWith("check-")),
      [],
    );
    assert.doesNotMatch(sh(root, "worktree", "list"), /check-/);
  };
  return { ...passeur, configure, warnings, assertClean };
}
