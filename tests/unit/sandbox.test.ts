import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { confinedScript } from "../../src/sandbox.ts";
import { temporary } from "../support/repo.ts";

const works = spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;
const skip = works ? false : "bwrap does not work here";

test("a confined script writes only where it may, whatever the directory is called", { skip }, (t) => {
  const root = temporary(t);
  const directory = join(root, "it's $HOME `x`");
  mkdirSync(join(directory, "kept"), { recursive: true });
  const script = join(root, "bash");
  const confinement = { writable: [directory], readOnly: [join(directory, "kept")], network: false };
  writeFileSync(script, confinedScript("bwrap", confinement, "/bin/bash"), { mode: 0o700 });
  const run = (command: string) => spawnSync(script, ["-c", command], { cwd: directory, encoding: "utf8" });

  assert.equal(run("echo x > made && cat made").stdout, "x\n");
  assert.match(run("echo x > kept/made").stderr, /Read-only file system/);
  const outside = join(homedir(), `passeur-sandbox-${process.pid}`);
  assert.match(run(`echo x > '${outside}'`).stderr, /Read-only file system/);
  assert.ok(!existsSync(outside));
  assert.equal(run("tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' '").stdout, "lo\n");
});
