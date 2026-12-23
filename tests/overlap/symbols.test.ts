import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { languageOf } from "../../src/overlap/languages.ts";
import { readFacts } from "../../src/overlap/symbols.ts";

async function read(path: string, source: string) {
  const language = languageOf(path);
  assert.ok(language, path);
  return readFacts(source, language);
}

const samples: [path: string, source: string, symbols: string][] = [
  [
    "a.ts",
    `export class A<T> { x = 1; get(a: number): string { const no = 1; return "" } }
export const f = (a) => { const no = 1; }; enum E { X } interface I { m(): void } type T = { a: 1 };
namespace N { export function h() {} } const { no } = f; it("x", () => { const no = 1; });`,
    "A A.get A.x E I I.m N.h T T.a f",
  ],
  ["a.tsx", "export function View() { return <b>{x}</b>; }", "View"],
  ["a.js", "class A { x = 1; m() {} static s = () => 1 }\nfunction g() {}", "A A.m A.s A.x g"],
  [
    "a.svelte",
    `<p>const no = 1;</p>\n<script lang="ts">let a = 1;\nfunction b() {}</script>\n<b>{a}</b>`,
    "a b",
  ],
  ["a.py", "@dec\ndef f(a):\n  no = 1\nclass C:\n  y = 1\n  def m(self): pass\nX = 3\n", "C C.m C.y X f"],
  [
    "a.rs",
    `impl<T> Foo for Bar<T> { fn m(&self) {} } impl Bar { const K: u8 = 1; fn n() { let no = 1; } }
pub struct S { a: u8 } mod n { fn z() {} } macro_rules! mm { () => {} } trait Q { fn r(); } enum E { X }`,
    "Bar.K Bar.n E E.X Foo for Bar.m Q Q.r S S.a mm n.z",
  ],
  [
    "a.go",
    "package p\nfunc (r *T) M(a int) { no := 1 }\nfunc F() {}\ntype S struct { A int }\nconst K = 1\nvar V = 2",
    "F K S S.A T.M V",
  ],
  [
    "A.java",
    "class A { int x; A() {} void m() { int no = 1; } enum E { X } } interface I { void z(); } record R(int a) {}",
    "A A.A A.E A.E.X A.m A.x I I.z R",
  ],
  [
    "a.cpp",
    `namespace n { class A { public: void m() {} int x; void p(int); }; }
void A::q(int a) { int no; } int *h() { return 0; } #define K 1
struct S {}; enum E { X }; template <class T> T g(T a) { return a; } using U = int; int f(int); class Fwd;`.replace(
      " #define",
      "\n#define",
    ),
    "A.q E E.X K S U f g h n.A n.A.m n.A.p n.A.x",
  ],
  [
    "a.cs",
    `namespace N { class A { int x; public A() {} void M() { int no = 1; } int P { get; set; } } }
interface I { void Z(); } record R(int a); struct S {} enum E { X }`,
    "E E.X I I.Z N.A N.A.A N.A.M N.A.P N.A.x R S",
  ],
  [
    "a.rb",
    "module M\n class A\n  def m; no = 1; end\n  def self.s; end\n  K = 1\n end\nend",
    "M.A M.A.K M.A.m M.A.s",
  ],
  [
    "a.php",
    "<?php class A { const K = 1; public $x; function m() { $no = 1; } } function f() {} interface I {} trait T {}",
    "A A.$x A.K A.m I T f",
  ],
  [
    "a.kt",
    `package p
data class Box(val a: Int) : Base() {
  val p: Int = 1
  fun size(s: Int): Int { val no = 1; return s }
  companion object {
    fun make(): Box = Box(1)
  }
}
object O { fun z() {} }
enum class E { A, B }
typealias T = Int
fun Box.ext() = 1`,
    "Box Box.a Box.make Box.p Box.size E E.A E.B O O.z T ext",
  ],
  [
    "a.lua",
    `local M = {}\nfunction M.size(a) local no = 1 end\nfunction M:meth() end\nlocal function f() end
M.g = function(x) local no = 1 end\nreturn M`,
    "M M.g M.meth M.size f",
  ],
  [
    "a.zig",
    `const S = struct { a: u8, pub fn size(self: *S) u8 { const no = 1; return no; } };
const E = enum { x };\npub fn f() void {}\nvar g: u8 = 1;\ntest "t" { const no = 1; }`,
    "E E.x S S.a S.size f g",
  ],
  [
    "a.odin",
    `package p\nBox :: struct { a: int }\nKind :: enum { A }\nK :: 1\ng : int = 1
size :: proc(b: ^Box) -> int { no := 1; return no }\nU :: union { int }`,
    "Box Box.a K Kind U g size",
  ],
  ["a.sh", "function f() { no=1; }\ng() { f x; }", "f g"],
];

for (const [path, source, expected] of samples) {
  test(`symbols: ${path}`, async () => {
    const { symbols } = await read(path, source);
    assert.equal([...symbols.keys()].sort().join(" "), expected);
  });
}

test("vendored grammars are the recorded ones", () => {
  const directory = new URL("../../grammars/", import.meta.url);
  const recorded = readFileSync(new URL("README.md", directory), "utf8");
  const files = readdirSync(directory).filter((name) => name.endsWith(".wasm"));
  assert.equal(files.length, 4);
  for (const name of files) {
    const sum = createHash("sha256")
      .update(readFileSync(new URL(name, directory)))
      .digest("hex");
    assert.match(recorded, new RegExp(`\`${name}\` .*\`${sum}\``));
  }
});

test("layout and comments are not changes", async () => {
  const one = await read("a.ts", "function f(a: string, b = 1) { return a; }");
  const two = await read("a.ts", "// new\nfunction f(\n  a: string, /* c */\n  b = 1) {\n  return a;\n}");
  assert.deepEqual(one.symbols.get("f"), two.symbols.get("f"));
});

test("incomplete source, as found in running work, is read as far as possible", async () => {
  const { symbols } = await read("a.ts", "function ok() {}\nclass B { m( {\n function");
  assert.ok(symbols.has("ok"));
});

test("only known extensions are read", () => {
  for (const path of ["README.md", "Makefile", "a.constructor", "a.ex"])
    assert.equal(languageOf(path), undefined);
});
