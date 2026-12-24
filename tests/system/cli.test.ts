import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { paths } from "../../src/paths.ts";
import { isolate } from "../support/passeur.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const passeur = (...args: string[]) => spawnSync(CLI, args, { encoding: "utf8" });

test("doctor names what is wrong and list shows open tasks", async (t) => {
  const { root, start, settled } = await isolate(t);
  assert.equal(passeur("doctor").status, 0);
  const id = await start("FAIL no");
  await settled(id);
  assert.match(passeur("list", root).stdout, new RegExp(`^failed +${id} +fake +Test task`));
  writeFileSync(paths.config(), '{"repositories": {"/nonexistent": {"setup": "x"}}}');
  assert.match(passeur("doctor").stdout, /FAIL +repositories +.*nonexistent/);
  writeFileSync(paths.config(), '{"agents": {"x": {"type": "codex", "program": "/nonexistent"}}}');
  const { status, stdout, stderr } = passeur("doctor");
  assert.equal(status, 1);
  assert.match(stdout, /ok +git.*FAIL +agents +no configured agent can run/s);
  assert.equal(stderr, "");
  assert.equal(passeur("nonsense").status, 2);
});
