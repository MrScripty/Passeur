import { breaks, type Files } from "../../support/overlap.ts";

const D =
  "pub struct Pt { pub a: u8 }\npub enum Kind { A, B }\npub trait Tr { fn go(&self); }\npub fn size(a: u8) -> u8 { a }\npub fn build() -> Result<Pt, ()> { Ok(Pt { a: 1 }) }\nimpl Pt {\n  pub fn area(&self, k: u8) -> u8 { k }\n  pub fn make() -> Self { Pt { a: 1 } }\n}\n";
const L = D.replace("size(a: u8)", "size(a: u8, b: u8)")
  .replace("area(&self, k: u8)", "area(&self, k: u8, m: u8)")
  .replace("{ pub a: u8 }", "{ pub a: u8, pub b: u8 }")
  .replaceAll("Pt { a: 1 }", "Pt { a: 1, b: 1 }")
  .replace("fn go(&self);", "fn go(&self); fn stop(&self);");
const B = {
  "Cargo.toml": '[package]\nname = "app"\n',
  "src/lib.rs": "pub mod def;\nmod u;\n",
  "src/def.rs": D,
};
const t = (n: string, use: string, e: number, base: Files = {}, left: Files = {}, path = "src/u.rs") =>
  breaks(n, e, { ...B, [path]: "\n", ...base }, { "src/def.rs": L, ...left }, { [path]: use });

t("use", "use crate::def::size;\nfn f() { size(1); }\n", 1);
t("path", "fn f() { crate::def::size(1); }\n", 1);
t("super", "use super::def;\nfn f() { def::size(1); }\n", 1);
t("group alias", "use crate::def::{self, size as s};\nfn f() { s(1); def::size(1); }\n", 1);
t("glob", "use crate::def::*;\nfn f() { size(1); }\n", 1);
t("reexport", "use crate::size;\nfn f() { size(1); }\n", 1, {
  "src/lib.rs": "pub mod def;\nmod u;\npub use def::size;\n",
});
t("typed", "use crate::def::Pt;\nfn f(p: &Pt) { p.area(1); }\n", 1);
t("arc", "use crate::def::Pt;\nuse std::sync::Arc;\nfn f(p: Arc<Pt>) { p.area(1); }\n", 1);
t("assoc", "use crate::def::Pt;\nfn f() { let p = Pt::make(); p.area(1); }\n", 1);
t("try", "use crate::def::build;\nfn f() -> Result<(), ()> { let p = build()?; p.area(1); Ok(()) }\n", 1);
t("field chain", "use crate::def::Pt;\nstruct S { p: Pt }\nimpl S { fn f(&self) { self.p.area(1); } }\n", 1);
t("literal", "use crate::def::Pt;\nfn f() { let p = Pt { a: 1 }; }\n", 1);
t("impl", "use crate::def::Tr;\nstruct S;\nimpl Tr for S { fn go(&self) {} }\n", 1);
t("type only", "use crate::def::Pt;\nfn f(p: &Pt) {}\n", 0);
t(
  "tests mod",
  `${D}#[cfg(test)]\nmod tests { use super::*; #[test] fn x() { size(1); } }\n`,
  0,
  {},
  {},
  "src/u.rs",
);
t(
  "workspace crate",
  "use app::def::size;\nfn f() { size(1); }\n",
  1,
  { "w/Cargo.toml": '[package]\nname = "w"\n[dependencies]\napp = { path = ".." }\n' },
  {},
  "w/src/lib.rs",
);
t(
  "registry crate same name",
  "use app::def::size;\nfn f() { size(1); }\n",
  0,
  { "w/Cargo.toml": '[package]\nname = "w"\n[dependencies]\napp = "1"\n' },
  {},
  "w/src/lib.rs",
);
t("external", "use foo::size;\nfn f() { size(1); }\n", 0);
t("external glob", "use foo::*;\nuse crate::def::*;\nfn f() { size(1); }\n", 0);
t("shadow", "use crate::def::Pt;\nfn f(size: fn(u8)) { size(1); }\n", 0);
t("closure param", "use crate::def::Pt;\nfn f(v: Vec<Pt>) { v.iter().map(|p| p.area(1)); }\n", 0);
t("other type", "struct Q;\nimpl Q { fn area(&self, k: u8) {} }\nfn f(p: Q) { p.area(1); }\n", 0);
t(
  "moved reexport",
  "use crate::def::size;\nfn f() { size(1); }\n",
  0,
  {},
  {
    "src/def.rs": `mod inner;\npub use inner::size;\n${D.replace(/pub fn size.*\n/, "")}`,
    "src/def/inner.rs": "pub fn size(a: u8) -> u8 { a }\n",
  },
);
t(
  "removed",
  "use crate::def::size;\nfn f() { size(1); }\n",
  1,
  {},
  { "src/def.rs": D.replace(/pub fn size.*\n/, "") },
);
t(
  "method other file",
  "use crate::def::Pt;\nfn f(p: &Pt) { p.wide(1); }\n",
  1,
  {
    "src/ext.rs": "use crate::def::Pt;\nimpl Pt { pub fn wide(&self, k: u8) {} }\n",
    "src/lib.rs": "pub mod def;\nmod u;\nmod ext;\n",
  },
  { "src/ext.rs": "use crate::def::Pt;\nimpl Pt { pub fn wide(&self) {} }\n" },
);
t("own type by Self", `${D}impl Pt { fn g(p: &Pt) -> u8 { Self::area(p, 1); Self::pick(1) } }\n`, 0);
t(
  "own case by Self",
  "use crate::def::Kind;\ntrait Next { fn next(self) -> Kind; }\nimpl Next for Kind { fn next(self) -> Kind { Self::B } }\n",
  1,
  {},
  { "src/def.rs": D.replace("A, B", "A, C") },
);

const removed = { "src/def.rs": D.replace("pub fn size(a: u8) -> u8 { a }\n", "") };
const included = "fn f() { size(1); }\n";
t("removed from what is imported", `use crate::def::size;\n${included}`, 1, {}, removed);
t(
  "included in another file",
  included,
  0,
  { "src/def.rs": `${D}include!("part.rs");\n` },
  { "src/def.rs": `${removed["src/def.rs"]}include!("part.rs");\n` },
  "src/part.rs",
);
t(
  "made by a macro",
  `use crate::def::size;\n${included}`,
  0,
  {},
  { "src/def.rs": `${removed["src/def.rs"]}make!(si, ze);\n` },
);
