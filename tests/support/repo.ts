import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";

/** A temporary directory with a space in its name, removed after the test. */
export function temporary(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), "passeur test "));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
  return path;
}

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

export function write(root: string, files: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    if (text === null) rmSync(file);
    else writeFileSync(file, text);
  }
}

export function commit(root: string, files: Record<string, string | null>, message = "change"): string {
  write(root, files);
  sh(root, "add", "--all");
  sh(root, "commit", "--quiet", "--allow-empty", "-m", message);
  return sh(root, "rev-parse", "HEAD");
}

export function createRepo(parent: string, files: Record<string, string>): string {
  const root = join(parent, "repo");
  mkdirSync(root);
  sh(root, "init", "--quiet", "--initial-branch=main");
  sh(root, "config", "user.name", "Test Author");
  sh(root, "config", "user.email", "author@example.invalid");
  commit(root, files, "base");
  return root;
}
