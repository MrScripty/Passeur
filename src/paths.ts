import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

const base = (variable: string, ...fallback: string[]) =>
  join(process.env[variable] || join(homedir(), ...fallback), "passeur");

/** Read on every call so that a test can point the process at temporary directories. */
export const paths = {
  config: () => join(base("XDG_CONFIG_HOME", ".config"), "config.json"),
  database: () => join(base("XDG_STATE_HOME", ".local", "state"), "passeur.db"),
  worktrees: () => join(base("XDG_STATE_HOME", ".local", "state"), "worktrees"),
  logs: (taskId: string) => join(base("XDG_STATE_HOME", ".local", "state"), "logs", taskId),
};

/** Task state may contain source code and prompts, so only the owner may read it. */
export function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

export function isInside(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory + sep);
}
