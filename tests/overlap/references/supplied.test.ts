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
const ju = "package c;\nimport a.b.Box;\nclass U { int f(Box b) { return b.getArea(); } }\n";
const jd = "package a.b;\npublic class Box {\n  int area;\n  public int getArea() { return area; }\n}\n";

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
  "java removed",
  "a/b/Box.java",
  "c/U.java",
  jd,
  "package a.b;\npublic class Box {\n  int area;\n}\n",
  ju,
  1,
);
g(
  "java lombok",
  "a/b/Box.java",
  "c/U.java",
  jd,
  "package a.b;\nimport lombok.Getter;\npublic class Box {\n  @Getter int area;\n}\n",
  ju,
  0,
);
g(
  "java toString",
  "a/b/Box.java",
  "c/U.java",
  jd.replace("int getArea", "String toString"),
  "package a.b;\npublic class Box {\n}\n",
  ju.replace("getArea", "toString"),
  0,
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
g(
  "kt removed",
  "a/B.kt",
  "c/U.kt",
  "package a\nclass Box {\n  fun area(k: Int): Int = k\n}\n",
  "package a\nclass Box {\n}\n",
  "package c\nimport a.Box\nfun f(b: Box) = b.area(1)\n",
  1,
);
g(
  "kt extension",
  "a/B.kt",
  "c/U.kt",
  "package a\nclass Box {\n  fun area(k: Int): Int = k\n}\n",
  "package a\nclass Box {\n}\nfun Box.area(k: Int): Int = k\n",
  "package c\nimport a.Box\nfun f(b: Box) = b.area(1)\n",
  0,
);
g(
  "rb removed",
  "d.rb",
  "u.rb",
  "class Box\n  def area(k)\n    k\n  end\nend\n",
  "class Box\nend\n",
  "require_relative 'd'\nBox.new.area(1)\n",
  1,
);
g(
  "rb defined",
  "d.rb",
  "u.rb",
  "class Box\n  def area(k)\n    k\n  end\nend\n",
  "class Box\n  define_method(:area) { |k| k }\nend\n",
  "require_relative 'd'\nBox.new.area(1)\n",
  0,
);
