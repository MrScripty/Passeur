import { breaks, type Files } from "../../support/overlap.ts";

const mk =
  (dp: string, up: string, D: string, L: string) =>
  (n: string, use: string, e: number, base: Files = {}, left: Files = {}) =>
    breaks(n, e, { [dp]: D, [up]: "\n", ...base }, { [dp]: L, ...left }, { [up]: use });
const CD =
  "namespace A.B {\n  public class Box {\n    public Box(int a) {}\n    public static int Size(int a) { return a; }\n    public int Area(int k) { return k; }\n  }\n}\n";
const CL = CD.replace("Size(int a)", "Size(int a, int b)")
  .replace("Area(int k)", "Area(int k, int m)")
  .replace("Box(int a)", "Box(int a, int z)");
const c = mk("A/Box.cs", "C/U.cs", CD, CL);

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
