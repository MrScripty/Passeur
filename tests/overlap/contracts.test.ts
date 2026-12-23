/** Changes to something that B uses, and whether they matter to that use. */
import { breaks, type Files } from "../support/overlap.ts";

const change =
  (definition: string, user: string, around: Files = {}) =>
  (name: string, expected: number, before: string, after: string, use: string) =>
    breaks(
      name,
      expected,
      { ...around, [definition]: before, [user]: "\n" },
      { [definition]: after },
      { [user]: use },
    );

const python = change("d.py", "u.py");
const size = "from d import size\n";
python(
  "a type hint is added",
  0,
  "def size(a):\n    return a\n",
  "def size(a: int) -> int:\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "a type changes",
  1,
  "def size(a: int):\n    return a\n",
  "def size(a: bytes):\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "a type is widened",
  0,
  "def size(a: int):\n    return a\n",
  "def size(a: int | None):\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "a default changes",
  0,
  "def size(a=1):\n    return a\n",
  "def size(a=2):\n    return a\n",
  `${size}size()\n`,
);
python(
  "a parameter becomes optional",
  0,
  "def size(a):\n    return a\n",
  "def size(a=2):\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "an unused option is removed",
  0,
  "def size(a, b=1):\n    return a\n",
  "def size(a):\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "a used option is removed",
  1,
  "def size(a, b=1):\n    return a\n",
  "def size(a):\n    return a\n",
  `${size}size(1, b=2)\n`,
);
python(
  "a parameter is renamed",
  0,
  "def size(a):\n    return a\n",
  "def size(b):\n    return b\n",
  `${size}size(1)\n`,
);
python(
  "a named argument is renamed",
  1,
  "def size(a):\n    return a\n",
  "def size(b):\n    return b\n",
  `${size}size(a=1)\n`,
);
python(
  "a parameter must now be named",
  1,
  "def size(a, b):\n    return a\n",
  "def size(a, *, b):\n    return a\n",
  `${size}size(1, 2)\n`,
);
python(
  "a parameter must now be named, and is",
  0,
  "def size(a, b):\n    return a\n",
  "def size(a, *, b):\n    return a\n",
  `${size}size(1, b=2)\n`,
);
python(
  "arguments are spread",
  0,
  "def size(a, b):\n    return a\n",
  "def size(a, b, c):\n    return a\n",
  `${size}size(*x)\n`,
);
python(
  "a function becomes async",
  1,
  "def size(a):\n    return a\n",
  "async def size(a):\n    return a\n",
  `${size}size(1)\n`,
);
python(
  "a parent is added",
  0,
  "class Box:\n    pass\n",
  "class Box(Base):\n    pass\n",
  "from d import Box\nBox()\n",
);
python("the import alone", 0, "def size(a):\n    return a\n", "def size(a, b):\n    return a\n", size);
python(
  "passed on without being called",
  0,
  "def size(a):\n    return a\n",
  "def size(a, b):\n    return a\n",
  `${size}map(size, [])\n`,
);

const script = change("d.ts", "u.ts");
const importSize = 'import { size } from "./d";\n';
script(
  "a function becomes an arrow function",
  0,
  "export function size(a: number) { return a; }\n",
  "export const size = (a: number) => a;\n",
  `${importSize}size(1);\n`,
);
script(
  "an arrow function gains a parameter",
  1,
  "export const size = (a: number) => a;\n",
  "export const size = (a: number, b: number) => a;\n",
  `${importSize}size(1);\n`,
);
script(
  "a type parameter is renamed",
  0,
  "export function size<T>(a: T): T { return a; }\n",
  "export function size<U>(a: U): U { return a; }\n",
  `${importSize}size(1);\n`,
);
script(
  "a result that nobody uses changes",
  0,
  "export function size(): number { return 1; }\n",
  "export function size(): string { return ''; }\n",
  `${importSize}size();\n`,
);
script(
  "a result that is used changes",
  1,
  "export function size(): number { return 1; }\n",
  "export function size(): string { return ''; }\n",
  `${importSize}export const a = size().toFixed();\n`,
);
script(
  "an interface is implemented",
  0,
  "export class Box {}\n",
  "export class Box implements Shape {}\n",
  'import { Box } from "./d";\nnew Box();\n',
);

const java = change("p/Box.java", "p/U.java");
const box = (header: string, body = "") => `package p;\n${header} {\n${body}}\n`;
const makesBox = "package p;\nclass U { Object f() { return new Box(); } }\n";
java(
  "a class becomes final and gains an interface",
  0,
  box("public class Box"),
  box("public final class Box implements Shape"),
  makesBox,
);
java(
  "a method becomes synchronized",
  0,
  box("class Box", "  int size(int a) { return a; }\n"),
  box("class Box", "  synchronized int size(final int a) { return a; }\n"),
  "package p;\nclass U { int f(Box b) { return b.size(1); } }\n",
);
java(
  "an instance method becomes static",
  0,
  box("class Box", "  int size(int a) { return a; }\n"),
  box("class Box", "  static int size(int a) { return a; }\n"),
  "package p;\nclass U { int f(Box b) { return b.size(1); } }\n",
);
java(
  "a static method belongs to instances",
  1,
  box("class Box", "  static int size(int a) { return a; }\n"),
  box("class Box", "  int size(int a) { return a; }\n"),
  "package p;\nclass U { int f() { return Box.size(1); } }\n",
);

const csharp = change("Box.cs", "U.cs");
csharp(
  "a class becomes partial",
  0,
  "class Box { public int Size(int a) { return a; } }\n",
  "partial class Box { public int Size(int a) { return a; } }\n",
  "class U { int F(Box b) { return b.Size(1); } }\n",
);
csharp(
  "a method is awaited inside",
  0,
  "class Box { public Task Size(int a) { return X; } }\n",
  "class Box { public async Task Size(int a) { await X; } }\n",
  "class U { Task F(Box b) { return b.Size(1); } }\n",
);

const crate = { "Cargo.toml": '[package]\nname = "p"\n', "src/lib.rs": "mod d;\nmod u;\n" };
const rust = change("src/d.rs", "src/u.rs", crate);
rust(
  "a function becomes const",
  0,
  "pub fn size(a: u8) -> u8 { a }\n",
  "pub const fn size(mut a: u8) -> u8 { a }\n",
  "use crate::d::size;\nfn f() -> u8 { size(1) }\n",
);
rust(
  "a type gains a derive",
  0,
  "pub struct Pt { pub a: u8 }\n",
  "#[derive(Debug)]\npub struct Pt { pub a: u8 }\n",
  "use crate::d::Pt;\nfn f() -> Pt { Pt { a: 1 } }\n",
);
rust(
  "a type gains a type parameter",
  1,
  "pub struct Pt { a: u8 }\n",
  "pub struct Pt<T> { a: T }\n",
  "use crate::d::Pt;\nfn f(p: &Pt) {}\n",
);
rust(
  "a new field is left to the rest",
  0,
  "pub struct Pt { pub a: u8 }\n",
  "pub struct Pt { pub a: u8, pub b: u8 }\n",
  "use crate::d::Pt;\nfn f(p: Pt) -> Pt { Pt { a: 1, ..p } }\n",
);
rust(
  "a method no longer returns a result",
  1,
  "pub fn size() -> Result<u8, ()> { Ok(1) }\n",
  "pub fn size() -> u8 { 1 }\n",
  "use crate::d::size;\nfn f() { let a = size().unwrap(); }\n",
);
rust(
  "the implementation already has the new member",
  0,
  "pub trait Tr { fn a(&self); }\n",
  "pub trait Tr { fn a(&self); fn b(&self); }\n",
  "use crate::d::Tr;\nstruct S;\nimpl Tr for S { fn a(&self) {} }\nimpl S { fn b(&self) {} }\n",
);

const shape = (fields: string) => `pub enum Shape { Dot, Tube { ${fields} }, Ball(u8) }\n`;
const useShape = "use crate::d::Shape;\n";
const tube = [shape("r: u8"), shape("r: u8, #[serde(default)] h: u8")] as const;
rust(
  "a case gains a field that making it leaves out",
  1,
  ...tube,
  `${useShape}fn f() -> Shape { Shape::Tube { r: 1 } }\n`,
);
rust(
  "a case gains a field that taking it apart leaves out",
  1,
  ...tube,
  `${useShape}fn f(s: Shape) { if let Shape::Tube { r } = s {} }\n`,
);
rust(
  "a case gains a field that taking it apart allows for",
  0,
  ...tube,
  `${useShape}fn f(s: Shape) { if let Shape::Tube { r, .. } = s {} }\n`,
);
rust("another case changes", 0, ...tube, `${useShape}fn f() -> Shape { Shape::Ball(1) }\n`);
rust(
  "a case gains an attribute",
  0,
  shape("r: u8"),
  shape("#[serde(default)] r: u8"),
  `${useShape}fn f() -> Shape { Shape::Tube { r: 1 } }\n`,
);
rust(
  "a tuple case gains an element",
  1,
  shape("r: u8"),
  shape("r: u8").replace("(u8)", "(u8, u8)"),
  `${useShape}fn f() -> Shape { Shape::Ball(1) }\n`,
);
rust(
  "a tuple struct gains an element",
  1,
  "pub struct Pt(pub u8);\n",
  "pub struct Pt(pub u8, pub u8);\n",
  "use crate::d::Pt;\nfn f() -> Pt { Pt(1) }\n",
);
rust(
  "a parameter's type is only renamed",
  0,
  "pub struct A;\npub fn make() -> A { A }\npub fn size(a: A) {}\n",
  "pub struct B;\npub fn make() -> B { B }\npub fn size(a: B) {}\n",
  "use crate::d::{make, size};\nfn f() { size(make()) }\n",
);
script(
  "a type is written in another way",
  0,
  "export type Id = 'a' | 'b';\n",
  "export type Id = Row['id'];\nexport interface Row { id: 'a' | 'b' }\n",
  'import type { Id } from "./d";\nexport const a: Id = "a";\n',
);

// Changes that look like they matter to a use, and do not.
const rs = (name: string, before: string, after: string, use: string, expected = 0) =>
  rust(name, expected, before, after, `use crate::d::*;\n${use}\n`);
rs(
  "a slice instead of a vector",
  "pub fn f(a: &Vec<u8>) {}\n",
  "pub fn f(a: &[u8]) {}\n",
  "fn u(a: Vec<u8>) { f(&a) }",
);
rs("another size of number", "pub fn f(a: u8) {}\n", "pub fn f(a: u64) {}\n", "fn u() { f(5) }");
rs(
  "a type deep inside a field",
  "pub struct S { pub a: Arc<RwLock<Option<String>>> }\n",
  "pub struct S { pub a: Arc<RwLock<Option<Secret>>> }\n",
  "async fn u(s: S) { *s.a.write().await = None; }",
);
rs("a handler is registered", "pub fn f(a: A) {}\n", "pub fn f(a: A, b: B) {}\n", "fn u() { route(get(f)) }");
rs(
  "a type parameter is inferred",
  "pub struct S { a: u8 }\nimpl S { pub fn new() -> S { x() } }\n",
  "pub struct S<T> { a: T }\nimpl<T> S<T> { pub fn new() -> S<T> { x() } }\n",
  "fn u() { S::new(); }",
);
rs(
  "a function takes the object itself",
  "pub struct S;\nimpl S { pub fn f(this: &S) {} }\n",
  "pub struct S;\nimpl S { pub fn f(&self) {} }\n",
  "fn u(s: S) { S::f(&s) }",
);
rs(
  "both kinds can be unwrapped",
  "pub fn f() -> Option<u8> { None }\n",
  "pub fn f() -> Result<u8, E> { x() }\n",
  "fn u() { f().unwrap(); }",
);
rs(
  "anything can be cloned",
  "pub fn f() -> String { x() }\n",
  "pub fn f() -> Option<String> { x() }\n",
  "fn u() { f().clone(); }",
);
rs(
  "a result may now be missing",
  "pub fn f() -> String { x() }\n",
  "pub fn f() -> Option<String> { x() }\n",
  "fn u() { f().len(); }",
  1,
);
rs(
  "a value instead of a reference",
  "pub fn f(a: &M) {}\n",
  "pub fn f(a: Vec<M>) {}\n",
  "fn u(m: M) { f(&m) }",
  1,
);
rs(
  "an async function is awaited by its user",
  "pub async fn f() {}\n",
  "pub async fn f() -> u8 { 1 }\n",
  "async fn u() { f().await }",
);

const ts = (name: string, before: string, after: string, use: string, expected = 0) =>
  script(name, expected, before, after, `import { f, type P } from "./d";\n${use}\n`);
const P = "export interface P { a: number }\n";
const F = "export function f(a?: P): number { return 1; }\n";
ts(
  "an async function is awaited anyway",
  `${P}${F}`,
  `${P}export async function f(a?: P): Promise<number> { return 1; }\n`,
  "export async function u() { await f(); return f(); }",
);
ts(
  "a promise is returned by an async function",
  `${P}export function f(): Promise<number> { return x; }\n`,
  `${P}export async function f(): Promise<number> { return x; }\n`,
  "f().then(console.log);",
);
ts(
  "an async function is not awaited",
  `${P}${F}`,
  `${P}export async function f(a?: P): Promise<number> { return 1; }\n`,
  "f().toFixed();",
  1,
);
ts(
  "a literal is asserted",
  `${P}${F}`,
  `export interface P { a: number; b: number }\n${F}`,
  "export const p = { a: 1 } as P;",
);
ts(
  "a field moves to a parent",
  `${P}${F}`,
  `interface Q { a: number }\nexport interface P extends Q {}\n${F}`,
  "export const p: P = { a: 1 };",
);
ts(
  "a callback takes more",
  `${P}export function f(a: number) {}\n`,
  `${P}export function f(a: number, b: number) {}\n`,
  "[1].map(f);",
);
ts(
  "a method that is implemented takes more",
  `export interface P { go(a: number): void }\n${F}`,
  `export interface P { go(a: number, b: number): void }\n${F}`,
  "class Q implements P { go(a: number) {} }",
);
ts(
  "a parent supplies the new member",
  `${P}${F}`,
  `export interface P { a: number; b(): void }\n${F}`,
  "class Q extends R implements P { a = 1 }",
);
change("d.js", "u.js")(
  "javascript takes any number of arguments",
  0,
  "export function size(a) {}\n",
  "export function size(a, b) {}\n",
  'import { size } from "./d.js";\nsize(1);\n',
);

python(
  "a decorator passes more",
  0,
  "@inject\ndef size(a):\n    pass\n",
  "@inject\ndef size(a, db):\n    pass\n",
  `${size}size(1)\n`,
);
python(
  "a coroutine is gathered",
  0,
  "def size():\n    return go()\n",
  "async def size():\n    return await go()\n",
  `${size}gather(size())\n`,
);

const csAbstract = "abstract class U : IBox { }\n";
csharp(
  "an abstract class leaves it to others",
  0,
  "interface IBox { void A(); }\n",
  "interface IBox { void A(); void B(); }\n",
  csAbstract,
);

const own = "pub fn own() -> Pt { Pt { a: 1 } }\n";
rs(
  "the changer uses it in the same way",
  `pub struct Pt { pub a: u8 }\n${own}`,
  `pub struct Pt { pub a: u8, pub b: u8 }\n${own}`,
  "fn u() -> Pt { Pt { a: 1 } }",
);
