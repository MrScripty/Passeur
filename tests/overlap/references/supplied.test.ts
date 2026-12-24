import { breaks, type Files } from "../../support/overlap.ts";

const g = (
  n: string,
  dp: string,
  up: string,
  D: string,
  L: string,
  use: string,
  e: number,
  extra: Files = {},
) => breaks(n, e, { [dp]: D, [up]: "\n", ...extra }, { [dp]: L }, { [up]: use });
const cg = { "Cargo.toml": '[package]\nname = "x"\n', "src/lib.rs": "mod a;\nmod b;\n" };
const ru = "use crate::a::Box2;\npub fn f(b: &Box2) -> u8 { b.area(1) }\n";
const rd = "pub struct Box2 { a: u8 }\nimpl Box2 { pub fn area(&self, k: u8) -> u8 { k } }\n";

g("rust removed", "src/a.rs", "src/b.rs", rd, "pub struct Box2 { a: u8 }\n", ru, 1, cg);
g("rust derive", "src/a.rs", "src/b.rs", rd, "#[derive(Area)]\npub struct Box2 { a: u8 }\n", ru, 0, cg);
g(
  "rust plain derive",
  "src/a.rs",
  "src/b.rs",
  rd,
  "#[derive(Clone, serde::Serialize)]\npub struct Box2 { a: u8 }\n",
  ru,
  1,
  cg,
);
g(
  "rust foreign trait",
  "src/a.rs",
  "src/b.rs",
  rd,
  "pub struct Box2 { a: u8 }\nimpl geo::Area for Box2 {}\n",
  ru,
  0,
  cg,
);
g(
  "rust local named as module",
  "src/a.rs",
  "src/b.rs",
  rd,
  "pub struct Box2 { a: u8 }\n",
  "use crate::a::Box2;\nmod a { pub fn area(k: u8) -> u8 { k } }\npub fn f(a: &Box2) -> u8 { a::area(1) }\n",
  0,
  cg,
);
g(
  "cs removed",
  "A.cs",
  "U.cs",
  "namespace A { public class Box { public int Area(int k) { return k; } } }\n",
  "namespace A { public class Box { } }\n",
  "using A;\nclass U { int F(Box b) { return b.Area(1); } }\n",
  1,
);
g(
  "cs extension",
  "A.cs",
  "U.cs",
  "namespace A { public class Box { public int Area(int k) { return k; } } }\n",
  "namespace A { public class Box { }\n public static class E { public static int Area(this Box b, int k) { return k; } } }\n",
  "using A;\nclass U { int F(Box b) { return b.Area(1); } }\n",
  0,
);
g(
  "cs partial",
  "A.cs",
  "U.cs",
  "namespace A { public class Box { public int Area(int k) { return k; } } }\n",
  "namespace A { public partial class Box { } }\n",
  "using A;\nclass U { int F(Box b) { return b.Area(1); } }\n",
  0,
);
g(
  "py removed",
  "d.py",
  "u.py",
  "class Box:\n    def area(self, k):\n        return k\n",
  "class Box:\n    pass\n",
  "from d import Box\nBox().area(1)\n",
  1,
);
g(
  "py decorated",
  "d.py",
  "u.py",
  "class Box:\n    def area(self, k):\n        return k\n",
  "@measured\nclass Box:\n    pass\n",
  "from d import Box\nBox().area(1)\n",
  0,
);
g(
  "py set outside",
  "d.py",
  "u.py",
  "class Box:\n    def area(self, k):\n        return k\n",
  "class Box:\n    pass\ndef area(self, k): return k\nBox.area = area\n",
  "from d import Box\nBox().area(1)\n",
  0,
);
