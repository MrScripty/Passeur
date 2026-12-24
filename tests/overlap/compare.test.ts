import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { overlap as compareFiles, type Files } from "../support/overlap.ts";

async function overlap(t: TestContext, base: Files, a: Files, b: Files) {
  const result = await compareFiles(t, base, a, b);
  return {
    ...result,
    brief: result.findings.map((f) => [f.kind, f.path, f.symbol].filter(Boolean).join(" ")).sort(),
  };
}

const PAD = "\n\n\n\n\n\n\n\n";

/** `define` has a signature and a body to vary; `use` calls it. */
const languages: Record<
  string,
  {
    define: (signature: string, body: string) => string;
    use: string;
    other: string;
    symbol: string;
    /** Files the language needs to find its way. */
    around?: Files;
    /** Name of the defining file, if not `def`. */
    file?: string;
    /** Has no import rules, so what its code refers to is not known. */
    isUnfollowed?: true;
  }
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
      `<h1/>\n<script lang="ts">\nexport function size(${s ? "scale: number" : ""}) {${PAD}  return ${b};\n}\n</script>\n`,
    use: "<script lang=\"ts\">\nimport { size } from './def.svelte';\nconst n = size();\n</script>\n",
    other: "<script>\n</script>\n",
    symbol: "size",
  },
  py: {
    define: (s, b) => `def size(${s ? "scale" : ""}):${PAD}    x = ${b}\n    return x\n`,
    use: "from defs import size\ndef added():\n    return size()\n",
    other: "import os\n",
    symbol: "size",
    file: "defs",
  },
  rs: {
    define: (s, b) =>
      `pub struct Box;\nimpl Box {\n  pub fn size(&self${s ? ", scale: u8" : ""}) -> u8 {${PAD}    ${b}\n  }\n}\n`,
    use: "use crate::def::Box;\nfn added(b: Box) -> u8 { b.size() }\n",
    other: "\n",
    around: { "Cargo.toml": '[package]\nname = "p"\n', "src/lib.rs": "mod def;\nmod user;\n" },
    symbol: "Box.size",
  },
  go: {
    define: (s, b) => `package p\n\nfunc Size(${s ? "scale int" : ""}) int {${PAD}\treturn ${b}\n}\n`,
    use: "package p\n\nfunc added() int { return Size() }\n",
    other: "package p\n",
    symbol: "Size",
    isUnfollowed: true,
  },
  java: {
    define: (s, b) =>
      `class Box {\n  static int size(${s ? "int scale" : ""}) {${PAD}    return ${b};\n  }\n}\n`,
    use: "class User {\n  int added() { return Box.size(); }\n}\n",
    other: "class User {\n}\n",
    symbol: "Box.size",
    isUnfollowed: true,
  },
  cs: {
    define: (s, b) =>
      `class Box {\n  static int Size(${s ? "int scale" : ""}) {${PAD}    return ${b};\n  }\n}\n`,
    use: "class User {\n  int Added() { return Box.Size(); }\n}\n",
    other: "class User {\n}\n",
    symbol: "Box.Size",
  },
  cpp: {
    define: (s, b) => `int area(${s ? "int scale" : ""}) {${PAD}  return ${b};\n}\n`,
    use: '#include "def.cpp"\nint added() { return area(); }\n',
    other: "\n",
    symbol: "area",
    isUnfollowed: true,
  },
  kt: {
    define: (s, b) => `package p\n\nfun size(${s ? "scale: Int" : ""}): Int {${PAD}  return ${b}\n}\n`,
    use: "package p\n\nfun added(): Int { return size() }\n",
    other: "package p\n",
    symbol: "size",
    isUnfollowed: true,
  },
  lua: {
    define: (s, b) =>
      `local M = {}\nfunction M.size(${s ? "scale" : ""})${PAD}  return ${b}\nend\nreturn M\n`,
    use: 'local m = require("def")\nlocal n = m.size()\n',
    other: "local x = 1\n",
    symbol: "M.size",
    isUnfollowed: true,
  },
  zig: {
    define: (s, b) => `pub fn size(${s ? "scale: u8" : ""}) u8 {${PAD}    return ${b};\n}\n`,
    use: 'const def = @import("def.zig");\nfn added() u8 { return def.size(); }\n',
    other: "\n",
    symbol: "size",
    isUnfollowed: true,
  },
  odin: {
    define: (s, b) => `package p\n\nsize :: proc(${s ? "scale: int" : ""}) -> int {${PAD}\treturn ${b}\n}\n`,
    use: "package p\n\nadded :: proc() -> int { return size() }\n",
    other: "package p\n",
    symbol: "size",
    isUnfollowed: true,
  },
  rb: {
    define: (s, b) => `def size(${s ? "scale" : ""})${PAD}  x = ${b}\n  x\nend\n`,
    use: "require_relative 'def'\ndef added\n  size()\nend\n",
    other: "require 'x'\n",
    symbol: "size",
    isUnfollowed: true,
  },
  php: {
    define: (s, b) => `<?php\nfunction size(${s ? "$scale" : ""}) {${PAD}  $x = ${b};\n  return $x;\n}\n`,
    use: "<?php\nfunction added() { return size(); }\n",
    other: "<?php\n",
    symbol: "size",
    isUnfollowed: true,
  },
};

for (const [extension, language] of Object.entries(languages)) {
  const { define, use, other, symbol, around = {}, file = "def", isUnfollowed } = language;
  const directory = extension === "rs" ? "src/" : "";
  const [def, user] = [`${directory}${file}.${extension}`, `${directory}user.${extension}`];
  const base = { ...around, [def]: define("", "1"), [user]: other };

  test(`${extension}: a new use of something whose signature changed`, async (t) => {
    const { brief, findings } = await overlap(t, base, { [def]: define("s", "1") }, { [user]: use });
    if (isUnfollowed) return assert.deepEqual(brief, []);
    assert.deepEqual(brief, [`changed-dependency ${def} ${symbol}`]);
    assert.match(
      findings[0]?.detail ?? "",
      /^A changes it: `.*([sS]ize|area).*` → `.*scale.*`\. B adds code .* in (src\/)?user\./s,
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
  const { findings } = await overlap(t, base, left, {
    "y.ts": 'import { gone, moved } from "./x";\ngone();\nmoved();\n',
  });
  const details = Object.fromEntries(findings.map((f) => [f.symbol, f.detail]));
  assert.match(details.gone ?? "", /removes or renames it/);
  assert.match(details.moved ?? "", /moves it to z\.ts/);
});

test("a new case matters where all cases are listed", async (t) => {
  const kind = (cases: string) => ({ "src/x.rs": `pub enum Kind { ${cases} }\n` });
  const lib = { "Cargo.toml": '[package]\nname = "p"\n', "src/lib.rs": "mod x;\nmod y;\n", "src/y.rs": "" };
  const match = (last: string) => ({
    "src/y.rs": `use crate::x::Kind;\nfn f(k: Kind) -> u8 { match k { Kind::A => 1, ${last} => 2 } }\n`,
  });
  const base = { ...lib, ...kind("A, B") };
  const listed = await overlap(t, base, kind("A, B, C"), match("Kind::B"));
  assert.deepEqual(listed.brief, ["changed-dependency src/x.rs Kind"]);
  assert.match(listed.findings[0]?.detail ?? "", /adds cases to it: `C`/);
});

for (const [name, added, arms] of [
  ["the rest are handled together", "C", "Kind::A => 1, _ => 2"],
  ["the rest are bound to a name", "C", "Kind::A => 1, Kind::B if true => 2, other => 3"],
  [
    "it is only part of what is matched",
    "C",
    "Err(Kind::A) => 1, Err(Kind::B) => 2, Err(e) => 3, Ok(_) => 4",
  ],
  ["it only exists under a condition", "#[cfg(test)] C", "Kind::A => 1, Kind::B => 2"],
] as const) {
  test(`a new case does not matter where ${name}`, async (t) => {
    const kind = (cases: string) => ({ "src/x.rs": `pub enum Kind { ${cases} }\n` });
    const lib = {
      "Cargo.toml": '[package]\nname = "p"\n',
      "src/lib.rs": "mod x;\nmod y;\n",
      "src/y.rs": "",
    };
    const use = `use crate::x::Kind;\nfn f(k: Kind) -> u8 { match g(k) { ${arms} } }\n`;
    const { brief } = await overlap(t, { ...lib, ...kind("A, B") }, kind(`A, B, ${added}`), {
      "src/y.rs": use,
    });
    assert.deepEqual(brief, []);
  });
}

test("nothing is called removed from a file in conflict", async (t) => {
  const box = (first: string, last: string) =>
    `class Box:\n    a = ${first}\n    def size(self${last}):\n        pass\n`;
  const base = { "x.py": box("1", ""), "y.py": "" };
  const right = { "x.py": box("3", ""), "y.py": "from x import Box\nBox().size()\n" };
  const { brief } = await overlap(t, base, { "x.py": box("2", ", a") }, right);
  assert.deepEqual(brief, ["conflict x.py"]);
});

for (const [name, text] of [
  ["a method of something unknown", "declare const context: any;\ncontext.store.get();"],
  ["a method of another type", "new Map<string, string>().get('a');"],
  ["a function of the same name", "function run() {}\nrun();"],
  ["a parameter of the same name", "export function g(run: () => void) { run(); }"],
  ["a name imported from elsewhere", "import { run } from 'node:test';\nrun();"],
  ["a name in a string or comment", "// run()\nexport const a = 'run()';"],
] as const) {
  test(`${name} is not a use`, async (t) => {
    const store = (parameter: string) =>
      `export class Store { get(${parameter}) {} }\nexport function run(${parameter}) {}\n`;
    const base = { "x.ts": store(""), "y.ts": "" };
    assert.deepEqual((await overlap(t, base, { "x.ts": store("a: 1") }, { "y.ts": `${text}\n` })).brief, []);
  });
}

test("a class is not changed by its members, their decorators or its docstring", async (t) => {
  const base = {
    "x.py": 'class Box:\n    """Old."""\n    @one\n    def a(self):\n        pass\n',
    "y.py": "",
  };
  const left = {
    "x.py":
      'class Box:\n    """New."""\n    @one\n    def a(self):\n        pass\n\n    @two\n    def b(self):\n        pass\n',
  };
  assert.deepEqual((await overlap(t, base, left, { "y.py": "from x import Box\nBox()\n" })).brief, []);
});

test("long signatures are cut down to the difference", async (t) => {
  const define = (extra: string) => {
    const parameters = Array.from({ length: 40 }, (_, i) => `f${i}: string${i === 20 ? extra : ""}`);
    return `export function big(${parameters.join(", ")}) {}\n`;
  };
  const strings = Array.from({ length: 40 }, () => "''").join(", ");
  const right = { "y.ts": `import { big } from "./x";\nbig(${strings});\n` };
  const base = { "x.ts": define(""), "y.ts": "" };
  const { findings } = await overlap(t, base, { "x.ts": define(", extra: number") }, right);
  assert.match(findings[0]?.detail ?? "", /`… .*extra: number,.* …`/);
  assert.ok((findings[0]?.detail.length ?? 999) < 300);
});

test("nothing is called removed while a file is too large to read", async (t) => {
  const base = {
    "x.py": "class Box:\n    def size(self):\n        pass\n",
    "y.py": "",
    "z.py": `# ${"x".repeat(3_100_000)}\n`,
  };
  const right = { "y.py": "from x import Box\nBox().size()\n" };
  assert.deepEqual((await overlap(t, base, { "x.py": "class Box:\n    pass\n" }, right)).brief, []);
});

test("files without a grammar fall back to the whole file", async (t) => {
  const text = (a: string, b: string) => `${a}${PAD}${b}\n`;
  const both = (value: string) => ({ "x.ex": value, "x.md": value });
  const { brief } = await overlap(t, both(text("a", "b")), both(text("A", "b")), both(text("a", "B")));
  assert.deepEqual(brief, ["same-file x.ex"]);
});

test("what could not be compared is said", async (t) => {
  const big = `// ${"x".repeat(3_100_000)}\n`;
  const { note } = await overlap(t, { "x.ts": "" }, { "x.ts": big }, { "y.ts": "" });
  assert.match(note ?? "", /x\.ts: not text, or larger/);
});
