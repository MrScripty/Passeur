import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type Comparison, compare } from "../../src/overlap/compare.ts";
import { commit, createRepo, sh, temporary } from "./repo.ts";

export type Files = Record<string, string | null>;

/** Compares two lines of work, A and B, that start from the same files. */
export async function overlap(t: TestContext, base: Files, a: Files, b: Files): Promise<Comparison> {
  const present = Object.entries(base).filter((entry): entry is [string, string] => entry[1] !== null);
  const root = createRepo(temporary(t), Object.fromEntries(present));
  const start = sh(root, "rev-parse", "HEAD");
  const [left = "", right = ""] = [a, b].map((files) => {
    sh(root, "checkout", "--quiet", "--detach", start);
    return commit(root, files);
  });
  return compare(root, { commit: left, name: "A" }, { commit: right, name: "B" });
}

/** Defines a test: how many of A's changes break code that B adds. */
export function breaks(name: string, expected: number, base: Files, a: Files, b: Files): void {
  test(name, async (t) => {
    const { findings, note } = await overlap(t, base, a, b);
    const broken = findings.filter(({ kind }) => kind === "changed-dependency");
    assert.equal(note, null);
    assert.equal(broken.length, expected, JSON.stringify(broken, null, 2));
  });
}
