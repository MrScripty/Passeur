import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { VERSION } from "../../src/version.ts";

let prefix = "";
before(() => {
  prefix = mkdtempSync(join(tmpdir(), "passeur package "));
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", prefix], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  const flags = ["--global", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund"];
  execFileSync("npm", ["install", ...flags, join(prefix, packed.filename)], { stdio: "ignore" });
});
after(() => rmSync(prefix, { recursive: true, force: true }));

test("the installed command runs", () => {
  const out = execFileSync(join(prefix, "bin/passeur"), ["--version"], { encoding: "utf8" });
  assert.equal(out.trim(), VERSION);
});
