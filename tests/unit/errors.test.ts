import assert from "node:assert/strict";
import { test } from "node:test";
import { PasseurError } from "../../src/errors.ts";

test("errors carry their code", () => {
  const error = new PasseurError("conflict", "busy");
  assert.equal(error.code, "conflict");
  assert.ok(error instanceof Error);
});
