import { breaks, type Files } from "../../support/overlap.ts";

const mk =
  (dp: string, up: string, D: string, L: string) =>
  (n: string, use: string, e: number, base: Files = {}, left: Files = {}) =>
    breaks(n, e, { [dp]: D, [up]: "\n", ...base }, { [dp]: L, ...left }, { [up]: use });
const JD =
  "package a.b;\npublic class Box {\n  public Box(int a) {}\n  public static int size(int a) { return a; }\n  public int area(int k) { return k; }\n  public Box next() { return this; }\n}\n";
const JL = JD.replace("size(int a)", "size(int a, int b)")
  .replace("area(int k)", "area(int k, int m)")
  .replace("Box(int a)", "Box(int a, int z)");
const j = mk("a/b/Box.java", "c/U.java", JD, JL);
const J = "package c;\nimport a.b.Box;\n";
const KD =
  "package a.b\nclass Box(val a: Int) {\n  fun area(k: Int): Int = k\n}\nfun size(a: Int): Int = a\ninterface Shape { fun m() }\n";
const KL = KD.replace("size(a: Int)", "size(a: Int, b: Int)")
  .replace("area(k: Int)", "area(k: Int, m: Int)")
  .replace("(val a: Int)", "(val a: Int, val b: Int)")
  .replace("fun m()", "fun m()\n  fun n()");
const k = mk("a/Box.kt", "c/U.kt", KD, KL);
const K = "package c\nimport a.b.Box\nimport a.b.size\n";
const CD =
  "namespace A.B {\n  public class Box {\n    public Box(int a) {}\n    public static int Size(int a) { return a; }\n    public int Area(int k) { return k; }\n  }\n}\n";
const CL = CD.replace("Size(int a)", "Size(int a, int b)")
  .replace("Area(int k)", "Area(int k, int m)")
  .replace("Box(int a)", "Box(int a, int z)");
const c = mk("A/Box.cs", "C/U.cs", CD, CL);
const PD =
  "<?php\nnamespace A\\B;\nclass Box {\n  public function __construct(int $a) {}\n  public static function size(int $a) { return $a; }\n  public function area(int $k): int { return $k; }\n}\nfunction help(int $a) { return $a; }\n";
const PL = PD.replace("size(int $a)", "size(int $a, int $b)")
  .replace("area(int $k)", "area(int $k, int $m)")
  .replace("help(int $a)", "help(int $a, int $b)")
  .replace("__construct(int $a)", "__construct(int $a, int $z)");
const p = mk("a/Box.php", "c/u.php", PD, PL);
const P = "<?php\nnamespace C;\nuse A\\B\\Box;\nuse function A\\B\\help;\n";

j("java static", `${J}class U { int f() { return Box.size(1); } }\n`, 1);
j("java typed", `${J}class U { int f(Box b) { return b.area(1); } }\n`, 1);
j("java new var", `${J}class U { int f() { var b = new Box(1); return b.area(1); } }\n`, 2);
j(
  "java field this",
  `${J}class U { private Box b; int f() { return this.b.area(1) + b.next().area(2); } }\n`,
  1,
);
j("java wildcard", "package c;\nimport a.b.*;\nclass U { int f() { return Box.size(1); } }\n", 1);
j(
  "java import static",
  "package c;\nimport static a.b.Box.size;\nclass U { int f() { return size(1); } }\n",
  1,
);
j("java other package", "package c;\nimport x.y.Box;\nclass U { int f() { return Box.size(1); } }\n", 0);
j("java not imported", "package c;\nclass U { int f() { return Box.size(1); } }\n", 0);
j(
  "java unknown wildcard",
  "package c;\nimport java.util.*;\nimport a.b.*;\nclass U { int f() { return Box.size(1); } }\n",
  0,
);
j("java lambda", `${J}class U { void f(java.util.List<Box> l) { l.forEach(b -> b.area(1)); } }\n`, 0);
j(
  "java overload",
  `${J}class U { int f() { return Box.size(1); } }\n`,
  0,
  { "a/b/Box.java": JD.replace("}\n}", "}\n  public static int size(String s) { return 1; }\n}") },
  { "a/b/Box.java": JL.replace("}\n}", "}\n  public static int size(String s) { return 1; }\n}") },
);
j("java subclass", `${J}class U extends Box { U() { super(1); } int f() { return area(1); } }\n`, 1);
k("kt fun + import", `${K}fun f(): Int = size(1)\n`, 1);
k("kt ctor+method", `${K}fun f(): Int { val b = Box(1); return b.area(1) }\n`, 2);
k("kt typed nullable", "package c\nimport a.b.Box\nfun f(b: Box?): Int? = b?.area(1)\n", 1);
k("kt same package", "package a.b\nfun f(): Int = size(1)\n", 1);
k("kt implements", "package c\nimport a.b.Shape\nclass Q : Shape { override fun m() {} }\n", 1);
k("kt apply", "package c\nimport a.b.*\nfun f(q: Q) { q.apply { size(1) } }\n", 0);
k("kt other", "package c\nfun f(): Int = size(1)\n", 0);
k("kt it", "package c\nimport a.b.Box\nfun f(l: List<Box>) = l.map { it.area(1) }\n", 0);
c("cs using", "using A.B;\nnamespace C { class U { int F() { return Box.Size(1); } } }\n", 1);
c(
  "cs new+var",
  "using A.B;\nnamespace C { class U { int F() { var b = new Box(1); return b.Area(1); } } }\n",
  2,
);
c(
  "cs field",
  "using A.B;\nnamespace C { class U { private readonly Box b; int F() { return this.b.Area(1); } } }\n",
  1,
);
c("cs nested ns", "namespace A.B.C { class U { int F() { return Box.Size(1); } } }\n", 1);
c("cs file scoped", "using A.B;\nnamespace C;\nclass U { int F(Box b) => b.Area(1); }\n", 1);
c("cs no using", "namespace C { class U { int F() { return Box.Size(1); } } }\n", 0);
c(
  "cs lambda",
  "using A.B;\nnamespace C { class U { void F(List<Box> l) { l.Select(b => b.Area(1)); } } }\n",
  0,
);
c("cs alias", "using Xy = A.B.Box;\nnamespace C { class U { int F() { return Xy.Size(1); } } }\n", 1);
p("php static", `${P}class U { function f() { return Box::size(1); } }\n`, 1);
p(
  "php new",
  "<?php\nnamespace C;\nuse A\\B\\Box;\nfunction f() { $b = new Box(1); return $b->area(1); }\n",
  2,
);
p(
  "php typed prop",
  "<?php\nnamespace C;\nuse A\\B\\Box;\nclass U { private Box $b; function f() { return $this->b->area(1); } }\n",
  1,
);
p(
  "php promoted",
  "<?php\nnamespace C;\nuse A\\B\\Box;\nclass U { function __construct(private Box $b) {} function f() { return $this->b->area(1); } }\n",
  1,
);
p("php fq", "<?php\nnamespace C;\nfunction f() { return \\A\\B\\Box::size(1); }\n", 1);
p("php other ns", "<?php\nnamespace C;\nuse X\\Box;\nfunction f() { return Box::size(1); }\n", 0);
p("php variable", "<?php\nnamespace C;\nfunction f($help) { return $help(1); }\n", 0);
p("php untyped", "<?php\nnamespace C;\nfunction f($b) { return $b->area(1); }\n", 0);

const settings = (type: string) =>
  `class Settings {\n  public ${type} Profile { get; init; } = Make();\n  public Box Main => Pick();\n}\n`;
const box = (area: string) => `class Box { public int Area(${area}) { return 1; } }\n`;
const useSettings = (use: string) => `class U { int F(Settings s) { return ${use}; } }\n`;
breaks(
  "cs through a property",
  1,
  { "Settings.cs": settings("string"), "Box.cs": box(""), "U.cs": "" },
  { "Box.cs": box("int a") },
  { "U.cs": useSettings("s.Main.Area()") },
);
breaks(
  "cs property of a library type",
  0,
  { "Settings.cs": settings("string"), "Box.cs": box(""), "U.cs": "" },
  { "Box.cs": box("int a") },
  { "U.cs": useSettings("s.Profile.Length") },
);
breaks(
  "cs property that changes type",
  1,
  { "Settings.cs": settings("string"), "Box.cs": box(""), "U.cs": "" },
  { "Settings.cs": settings("int") },
  { "U.cs": useSettings("s.Profile.Length") },
);
const callable = (area: string) => `public class Callable { public int Area(${area}) { return 1; } }\n`;
const useCallable = "class U { int F(Callable c) { return c.Area(); } }\n";
const stub = { "tests/Stubs.cs": callable("") };
const changedStub = { "tests/Stubs.cs": callable("int a") };
breaks("cs stand-in for a library", 0, { ...stub, "U.cs": "" }, changedStub, { "U.cs": useCallable });
breaks("cs stand-in used by its tests", 1, { ...stub, "tests/U.cs": "" }, changedStub, {
  "tests/U.cs": useCallable,
});
