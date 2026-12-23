import { breaks, type Files } from "../../support/overlap.ts";

const mk =
  (dp: string, up: string, D: string, L: string, B: Files = {}) =>
  (n: string, use: string, e: number, base: Files = {}, left: Files = {}) =>
    breaks(n, e, { [dp]: D, [up]: "\n", ...B, ...base }, { [dp]: L, ...left }, { [up]: use });
const CD =
  "#pragma once\nnamespace g {\nstruct Base { int id(int a); };\nclass Box : public Base {\npublic:\n  Box(int a);\n  int area(int k) const;\n  Base inner;\n};\nint extent(int a);\n}\nint plain(int a);\n";
const CL = CD.replace("extent(int a)", "extent(int a, int b)")
  .replace("area(int k)", "area(int k, int m)")
  .replace("plain(int a)", "plain(int a, int b)")
  .replace("id(int a)", "id(int a, int b)");
const c = mk("inc/def.h", "src/u.cpp", CD, CL);
const RD =
  "class Box\n  def initialize(a)\n    @a = a\n  end\n  def area(k)\n    k\n  end\n  def self.make(a)\n    new(a)\n  end\nend\ndef help(a)\n  a\nend\n";
const RL = RD.replace("area(k)", "area(k, m)")
  .replace("make(a)", "make(a, b)")
  .replace("help(a)", "help(a, b)")
  .replace("initialize(a)", "initialize(a, z)");
const r = mk("lib/box.rb", "lib/u.rb", RD, RL);
const R = 'require_relative "box"\n';
const s = mk(
  "lib/x.sh",
  "u.sh",
  "size() {\n  echo 1\n}\nother() {\n  echo 2\n}\n",
  "other() {\n  echo 2\n}\n",
);
const LD = "local M = {}\nfunction M.size(a) return a end\nfunction M.keep(a) return a end\nreturn M\n";
const l = mk("lua/a/def.lua", "lua/u.lua", LD, LD.replace("function M.size(a) return a end\n", ""));
const ZD =
  "pub const Box = struct {\n  a: u8,\n  pub fn init(a: u8) Box { return .{ .a = a }; }\n  pub fn area(self: *Box, k: u8) u8 { return k; }\n};\npub fn size(a: u8) u8 { return a; }\n";
const ZL = ZD.replace("size(a: u8)", "size(a: u8, b: u8)").replace("k: u8)", "k: u8, m: u8)");
const z = mk("src/def.zig", "src/u.zig", ZD, ZL);
const OD = "package d\nBox :: struct { a: int }\nsize :: proc(a: int) -> int { return a }\n";
const OL = OD.replace("proc(a: int)", "proc(a: int, b: int)").replace("a: int }", "b: int }");
const o = mk("d/d.odin", "m/m.odin", OD, OL);
const O = 'package m\nimport "../d"\n';

c("c++ namespaced fn", '#include "../inc/def.h"\nint f() { return g::extent(1); }\n', 1);
c("c++ using ns", '#include "def.h"\nusing namespace g;\nint f() { return extent(1); }\n', 1);
c("c++ using decl", '#include "def.h"\nusing g::extent;\nint f() { return extent(1); }\n', 1);
c("c++ typed", '#include "def.h"\nint f(const g::Box& b) { return b.area(1); }\n', 1);
c("c++ ptr new", '#include "def.h"\nint f() { auto* b = new g::Box(1); return b->area(1); }\n', 1);
c(
  "c++ unique_ptr",
  '#include <memory>\n#include "def.h"\nint f(std::unique_ptr<g::Box> b) { return b->area(1); }\n',
  1,
);
c("c++ inherited", '#include "def.h"\nint f(g::Box b) { return b.id(1) + b.inner.id(2); }\n', 1);
c("c++ within namespace", '#include "def.h"\nnamespace g { int f() { return extent(1); } }\n', 1);
c("c plain", '#include "def.h"\nint f() { return plain(1); }\n', 1);
c("c++ no include", "int f() { return plain(1); }\n", 0);
c(
  "c++ other namespace",
  '#include "def.h"\nnamespace h { int extent(int); int f() { return extent(1); } }\n',
  0,
);
c("c++ wrong scope", '#include "def.h"\nint f() { return h::extent(1); }\n', 0);
c("c++ overload", '#include "def.h"\nint plain(char* s);\nint f() { return plain(1); }\n', 0);
c("c++ param shadows", '#include "def.h"\nint f(int (*plain)(int)) { return plain(1); }\n', 0);
c(
  "c++ rename param",
  '#include "def.h"\nint f() { return plain(1); }\n',
  0,
  {},
  { "inc/def.h": CD.replace("plain(int a)", "plain(int)") },
);
r("rb new + method", `${R}def f\n  b = Box.new(1)\n  b.area(1)\nend\n`, 2);
r("rb class method", `${R}Box.make(1)\n`, 1);
r("rb function", `${R}def f\n  help(1)\nend\n`, 1);
r("rb function not required", "def f\n  help(1)\nend\n", 0);
r("rb untyped", `${R}def f(b)\n  b.area(1)\nend\n`, 0);
r("rb local", `${R}def f(help)\n  help\nend\n`, 0);
r(
  "rb rename",
  `${R}def f\n  help(1)\nend\n`,
  0,
  {},
  { "lib/box.rb": RD.replace("def help(a)\n  a", "def help(q)\n  q") },
);
r("rb reopened", `${R}Box.make(1)\n`, 0, { "lib/more.rb": "class Box\n  def z\n  end\nend\n" });
s("sh source", ". ./lib/x.sh\nsize 1\n", 1);
s("sh dirname", 'source "$(dirname "$0")/lib/x.sh"\nsize 1\n', 1);
s("sh not sourced", "size 1\n", 0);
s("sh argument", ". ./lib/x.sh\necho size\n", 0);
s("sh kept", ". ./lib/x.sh\nother 1\n", 0);
l("lua require", 'local d = require("a.def")\nlocal n = d.size(1)\n', 1);
l("lua in function", 'local d = require "a.def"\nlocal function f() return d.size(1) end\n', 1);
l("lua other module", 'local d = require("b.def")\nlocal n = d.size(1)\n', 0);
l("lua kept", 'local d = require("a.def")\nlocal n = d.keep(1)\n', 0);
l("lua shadow", 'local d = require("a.def")\nlocal function f(d) return d.size(1) end\n', 0);
z("zig import", 'const def = @import("def.zig");\nfn f() u8 { return def.size(1); }\n', 1);
z("zig alias member", 'const Box = @import("def.zig").Box;\nfn f(b: *Box) u8 { return b.area(1); }\n', 1);
z(
  "zig init",
  'const def = @import("def.zig");\nfn f() u8 { var b = def.Box.init(1); return b.area(1); }\n',
  1,
);
z("zig alias fn", 'const size = @import("def.zig").size;\nfn f() u8 { return size(1); }\n', 0);
z("zig other", 'const def = @import("other");\nfn f() u8 { return def.size(1); }\n', 0);
z(
  "zig payload",
  'const def = @import("def.zig");\nfn f(l: []T) void { for (l) |def| { def.size(1); } }\n',
  0,
);
o("odin import", `${O}f :: proc() -> int { return d.size(1) }\n`, 1);
o("odin assign", `${O}f :: proc() -> int { n := d.size(1); return n }\n`, 1);
o("odin other", 'package m\nimport d "../e"\nf :: proc() -> int { return d.size(1) }\n', 0);
o("odin field", `${O}f :: proc(b: ^d.Box) -> int { return b.a }\n`, 1);
