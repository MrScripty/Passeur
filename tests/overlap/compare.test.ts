import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { compare } from "../../src/overlap/compare.ts";
import { commit, createRepo, sh, temporary } from "../support/repo.ts";

type Files = Record<string, string | null>;

async function overlap(t: TestContext, base: Record<string, string>, left: Files, right: Files) {
  const root = createRepo(temporary(t), base);
  const start = sh(root, "rev-parse", "HEAD");
  const tips = [left, right].map((files) => {
    sh(root, "checkout", "--quiet", "--detach", start);
    return commit(root, files);
  });
  const [a = "", b = ""] = tips;
  const result = await compare(root, { commit: a, name: "A" }, { commit: b, name: "B" });
  return {
    ...result,
    brief: result.findings.map((f) => [f.kind, f.path, f.symbol].filter(Boolean).join(" ")).sort(),
  };
}

const PAD = "\n\n\n\n\n\n\n\n";

/** `define` has a signature and a body to vary; `use` calls it. */
const languages: Record<
  string,
  { define: (signature: string, body: string) => string; use: string; other: string; symbol: string }
> = {
  ts: {
    define: (s, b) =>
      `export class Box {\n  size(${s ? "scale: number" : ""}) {${PAD}    return ${b};\n  }\n}\n`,
    use: "import { Box } from './def';\nexport function added(box: Box) { return box.size(); }\n",
    other: "import { Box } from './def';\n",
    symbol: "Box.size",
  },
  svelte: {
    define: (s, b) =>
      `<h1/>\n<script>\nexport function size(${s ? "scale" : ""}) {${PAD}  return ${b};\n}\n</script>\n`,
    use: "<script>\nimport { size } from './def.svelte';\nconst n = size();\n</script>\n",
    other: "<script>\n</script>\n",
    symbol: "size",
  },
  py: {
    define: (s, b) => `def size(${s ? "scale" : ""}):${PAD}    x = ${b}\n    return x\n`,
    use: "from defs import size\ndef added():\n    return size()\n",
    other: "import os\n",
    symbol: "size",
  },
  rs: {
    define: (s, b) =>
      `pub struct Box;\nimpl Box {\n  pub fn size(&self${s ? ", scale: u8" : ""}) -> u8 {${PAD}    ${b}\n  }\n}\n`,
    use: "use crate::Box;\nfn added(b: Box) -> u8 { b.size() }\n",
    other: "use crate::Box;\n",
    symbol: "Box.size",
  },
  go: {
    define: (s, b) => `package p\n\nfunc Size(${s ? "scale int" : ""}) int {${PAD}\treturn ${b}\n}\n`,
    use: "package p\n\nfunc added() int { return Size() }\n",
    other: "package p\n",
    symbol: "Size",
  },
  java: {
    define: (s, b) =>
      `class Box {\n  static int size(${s ? "int scale" : ""}) {${PAD}    return ${b};\n  }\n}\n`,
    use: "class User {\n  int added() { return Box.size(); }\n}\n",
    other: "class User {\n}\n",
    symbol: "Box.size",
  },
  cs: {
    define: (s, b) =>
      `class Box {\n  static int Size(${s ? "int scale" : ""}) {${PAD}    return ${b};\n  }\n}\n`,
    use: "class User {\n  int Added() { return Box.Size(); }\n}\n",
    other: "class User {\n}\n",
    symbol: "Box.Size",
  },
  cpp: {
    define: (s, b) => `int size(${s ? "int scale" : ""}) {${PAD}  return ${b};\n}\n`,
    use: "int added() { return size(); }\n",
    other: "\n",
    symbol: "size",
  },
  kt: {
    define: (s, b) => `package p\n\nfun size(${s ? "scale: Int" : ""}): Int {${PAD}  return ${b}\n}\n`,
    use: "package p\n\nfun added(): Int { return size() }\n",
    other: "package p\n",
    symbol: "size",
  },
  lua: {
    define: (s, b) =>
      `local M = {}\nfunction M.size(${s ? "scale" : ""})${PAD}  return ${b}\nend\nreturn M\n`,
    use: 'local m = require("def")\nlocal n = m.size()\n',
    other: "local x = 1\n",
    symbol: "M.size",
  },
  zig: {
    define: (s, b) => `pub fn size(${s ? "scale: u8" : ""}) u8 {${PAD}    return ${b};\n}\n`,
    use: 'const def = @import("def.zig");\nfn added() u8 { return def.size(); }\n',
    other: "\n",
    symbol: "size",
  },
  odin: {
    define: (s, b) => `package p\n\nsize :: proc(${s ? "scale: int" : ""}) -> int {${PAD}\treturn ${b}\n}\n`,
    use: "package p\n\nadded :: proc() -> int { return size() }\n",
    other: "package p\n",
    symbol: "size",
  },
  rb: {
    define: (s, b) => `def size(${s ? "scale" : ""})${PAD}  x = ${b}\n  x\nend\n`,
    use: "def added\n  size()\nend\n",
    other: "require 'x'\n",
    symbol: "size",
  },
  php: {
    define: (s, b) => `<?php\nfunction size(${s ? "$scale" : ""}) {${PAD}  $x = ${b};\n  return $x;\n}\n`,
    use: "<?php\nfunction added() { return size(); }\n",
    other: "<?php\n",
    symbol: "size",
  },
};

for (const [extension, { define, use, other, symbol }] of Object.entries(languages)) {
  const [def, user] = [`def.${extension}`, `user.${extension}`];
  const base = { [def]: define("", "1"), [user]: other };

  test(`${extension}: a new use of something whose signature changed`, async (t) => {
    const { brief, findings } = await overlap(t, base, { [def]: define("s", "1") }, { [user]: use });
    assert.deepEqual(brief, [`changed-dependency ${def} ${symbol}`]);
    assert.match(
      findings[0]?.detail ?? "",
      /^A changes it: `.*[sS]ize.*` → `.*scale.*`\. B adds code .* in user\./s,
    );
  });

  test(`${extension}: two edits of one symbol that merge cleanly`, async (t) => {
    const { brief } = await overlap(t, base, { [def]: define("s", "1") }, { [def]: define("", "2") });
    assert.deepEqual(brief, [`same-symbol ${def} ${symbol}`]);
  });

  test(`${extension}: a body change does not concern new users`, async (t) => {
    assert.deepEqual((await overlap(t, base, { [def]: define("", "2") }, { [user]: use })).brief, []);
  });
}

const functions = (a: string, b: string) => `function a() {\n  ${a}\n}${PAD}function b() {\n  ${b}\n}\n`;

test("distant edits of one function are reported and of two functions are not", async (t) => {
  const body = (first: string, last: string) => `function a() {\n  ${first}${PAD}  ${last}\n}\n`;
  const base = { "x.ts": body("one();", "two();") };
  const same = await overlap(
    t,
    base,
    { "x.ts": body("ONE();", "two();") },
    { "x.ts": body("one();", "TWO();") },
  );
  assert.deepEqual(same.brief, ["same-symbol x.ts a"]);
});

test("edits of different functions in one file are not reported", async (t) => {
  const base = { "x.ts": functions("one();", "two();") };
  const left = { "x.ts": functions("ONE();", "two();") };
  assert.deepEqual((await overlap(t, base, left, { "x.ts": functions("one();", "TWO();") })).brief, []);
});

test("identical changes are not reported", async (t) => {
  const change = { "x.ts": functions("ONE();", "two();") };
  assert.deepEqual((await overlap(t, { "x.ts": functions("one();", "two();") }, change, change)).brief, []);
});

test("textual conflicts name the symbols involved", async (t) => {
  const base = { "x.ts": functions("one();", "two();") };
  const [left, right] = [{ "x.ts": functions("L();", "two();") }, { "x.ts": functions("R();", "two();") }];
  const { brief, findings } = await overlap(t, base, left, right);
  assert.deepEqual(brief, ["conflict x.ts"]);
  assert.match(findings[0]?.detail ?? "", /Both change a\./);
});

test("removed and moved symbols are reported to new users", async (t) => {
  const base = { "x.ts": "export function gone() {}\nexport function moved() {}\n", "y.ts": "" };
  const left = { "x.ts": "", "z.ts": "export function moved() {}\n" };
  const { findings } = await overlap(t, base, left, { "y.ts": "gone();\nmoved();\n" });
  const details = Object.fromEntries(findings.map((f) => [f.symbol, f.detail]));
  assert.match(details.gone ?? "", /removes or renames it/);
  assert.match(details.moved ?? "", /moves it to z\.ts/);
});

test("types count as changed when any member does", async (t) => {
  const base = { "x.rs": "pub enum Kind { A, B }\n", "y.rs": "" };
  const right = { "y.rs": "fn f(k: Kind) -> u8 { match k { Kind::A => 1, Kind::B => 2 } }\n" };
  const { brief } = await overlap(t, base, { "x.rs": "pub enum Kind { A, B, C }\n" }, right);
  assert.deepEqual(brief, ["changed-dependency x.rs Kind"]);
});

test("unrelated uses of a common name are not reported", async (t) => {
  const base = { "x.ts": "export class Store { get() {} }\nexport function run() {}\n", "y.ts": "" };
  const left = { "x.ts": "export class Store { get(a: 1) {} }\nexport function run(a: 1) {}\n" };
  for (const text of ["cache.get();", "function run() {}\nrun();", "function g(run) { run(); }"]) {
    assert.deepEqual((await overlap(t, base, left, { "y.ts": text })).brief, [], text);
  }
  assert.equal((await overlap(t, base, left, { "y.ts": "context.store.get();" })).brief.length, 1);
});

test("symbols are only matched where the language makes them visible", async (t) => {
  const rust = (visibility: string) => ({
    base: { "a/src/x/mod.rs": `${visibility} struct Kind { a: u8 }\n` },
    left: { "a/src/x/mod.rs": `${visibility} struct Kind { a: u16 }\n` },
  });
  const cases: [string, string, boolean][] = [
    ["", "b/src/y.rs", false],
    ["", "a/src/x/inner.rs", true],
    ["pub(crate)", "a/src/y.rs", true],
    ["pub(crate)", "b/src/y.rs", false],
    ["pub", "b/src/y.rs", true],
  ];
  for (const [visibility, user, expected] of cases) {
    const { base, left } = rust(visibility);
    const { brief } = await overlap(t, { ...base, [user]: "" }, left, { [user]: "fn f(k: Kind) {}\n" });
    assert.equal(brief.length === 1, expected, `${visibility} from ${user}`);
  }
});

test("a class is not changed by its members, their decorators or its docstring", async (t) => {
  const base = {
    "x.py": 'class Box:\n    """Old."""\n    @one\n    def a(self):\n        pass\n',
    "y.py": "",
  };
  const left = {
    "x.py":
      'class Box:\n    """New."""\n    @one\n    def a(self):\n        pass\n\n    @two\n    def b(self):\n        pass\n',
  };
  assert.deepEqual((await overlap(t, base, left, { "y.py": "Box()\n" })).brief, []);
});

test("long signatures are cut down to the difference", async (t) => {
  const fields = (extra: string) =>
    Array.from({ length: 40 }, (_, i) => `f${i}: string;${i === 20 ? extra : ""}`);
  const define = (extra: string) => `export interface Big { ${fields(extra).join(" ")} }\n`;
  const right = { "y.ts": "const b: Big = make();\n" };
  const { findings } = await overlap(
    t,
    { "x.ts": define(""), "y.ts": "" },
    { "x.ts": define(" extra: number;") },
    right,
  );
  assert.match(findings[0]?.detail ?? "", /`… .*extra: number;.* …`/);
  assert.ok((findings[0]?.detail.length ?? 999) < 250);
});

test("files without a grammar fall back to the whole file", async (t) => {
  const text = (a: string, b: string) => `${a}${PAD}${b}\n`;
  const both = (value: string) => ({ "x.ex": value, "x.md": value });
  const { brief } = await overlap(t, both(text("a", "b")), both(text("A", "b")), both(text("a", "B")));
  assert.deepEqual(brief, ["same-file x.ex"]);
});

test("what could not be compared is said", async (t) => {
  const big = `// ${"x".repeat(1_100_000)}\n`;
  const { note } = await overlap(t, { "x.ts": "" }, { "x.ts": big }, { "y.ts": "" });
  assert.match(note ?? "", /x\.ts: not text, or larger/);
});
