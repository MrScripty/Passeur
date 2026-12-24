/** Confines a program with Bubblewrap: agents that have no sandbox of their own, and a repository's own commands. */
import { tmpdir } from "node:os";

export type Confinement = Readonly<{
  /** Existing directories that may be written, besides the temporary ones. */
  writable: readonly string[];
  /** Directories that may not be written even if they are inside a writable one. */
  readOnly?: readonly string[];
  network: boolean;
}>;

/** Arguments for `bwrap`, to be followed by a program and its own arguments. */
export function confine({ writable, readOnly = [], network }: Confinement): string[] {
  const bind = (kind: string, paths: Iterable<string>) => [...paths].flatMap((path) => [kind, path, path]);
  return [
    ...["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"],
    ...bind("--bind", new Set(["/tmp", tmpdir(), ...writable])),
    ...bind("--ro-bind", readOnly),
    ...(network ? [] : ["--unshare-net"]),
    "--",
  ];
}

/** A shell script that runs `program`, confined, with the script's own arguments. */
export function confinedScript(bwrap: string, confinement: Confinement, program: string): string {
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nexec ${[bwrap, ...confine(confinement), program].map(quote).join(" ")} "$@"\n`;
}

const ALLOWED =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|TZ|TERM|TMPDIR|XDG_[A-Z_]+|CODEX_HOME|CLAUDE_CONFIG_DIR|(HTTPS?|ALL|NO)_PROXY)$/i;

/** An ordinary login environment, without whatever secrets the caller happens to hold. `also` names more variables. */
export function loginEnvironment(also: readonly string[] = []): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => ALLOWED.test(name) || also.includes(name)),
  );
}
