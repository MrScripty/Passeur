import { breaks, type Files } from "../../support/overlap.ts";

const D =
  "package d\n\ntype Box struct{ A int }\n\nfunc Size(a int) int { return a }\n\nfunc New() (*Box, error) { return &Box{}, nil }\n\nfunc (b *Box) Area(k int) int { return k }\n";
const L = D.replace("Size(a int)", "Size(a, z int)").replace("Area(k int)", "Area(k int, m string)");
const I = 'package m\n\nimport "ex.com/r/d"\n\n';
const t = (n: string, use: string, e: number, base: Files = {}, left: Files = {}, path = "m/u.go") =>
  breaks(
    n,
    e,
    { "go.mod": "module ex.com/r\n", "d/d.go": D, [path]: "package m\n", ...base },
    { "d/d.go": L, ...left },
    { [path]: use },
  );

t("import", `${I}func f() int { return d.Size(1) }\n`, 1);
t("alias", `${I.replace('"ex', 'q "ex')}func f() int { return q.Size(1) }\n`, 1);
t("same package", "package d\n\nfunc f() int { return Size(1) }\n", 1, {}, {}, "d/u.go");
t("param receiver", `${I}func f(b *d.Box) int { return b.Area(1) }\n`, 1);
t("multi result", `${I}func f() int { b, err := d.New(); _ = err; return b.Area(1) }\n`, 1);
t("literal", `${I}func f() int { b := &d.Box{A: 1}; return b.Area(1) }\n`, 1);
t("field", `${I}type S struct{ b *d.Box }\nfunc (s *S) f() int { return s.b.Area(1) }\n`, 1);
t("embedded", `${I}type S struct{ *d.Box }\nfunc (s *S) f() int { return s.Area(1) }\n`, 1);
t("other module", `${I.replace("ex.com/r/d", "ex.com/other/d")}func f() int { return d.Size(1) }\n`, 0);
t("shadowed package", `${I}func f(d T) int { return d.Size(1) }\n`, 0);
t("shadowed local", "package d\n\nfunc f(Size func(int) int) int { return Size(1) }\n", 0, {}, {}, "d/u.go");
t("other package", "package m\n\nfunc Size(a int) int { return a }\nfunc f() int { return Size(1) }\n", 0);
t(
  "rename param",
  `${I}func f() int { return d.Size(1) }\n`,
  0,
  {},
  { "d/d.go": D.replace("Size(a int) int { return a", "Size(q int) int { return q") },
);
t(
  "moved within package",
  `${I}func f() int { return d.Size(1) }\n`,
  0,
  {},
  {
    "d/d.go": D.replace("func Size(a int) int { return a }\n", ""),
    "d/e.go": "package d\n\nfunc Size(a int) int { return a }\n",
  },
);
t(
  "removed",
  `${I}func f() int { return d.Size(1) }\n`,
  1,
  {},
  { "d/d.go": D.replace("func Size(a int) int { return a }\n", "") },
);
t("type switch", `${I}func f(x any) { switch b := x.(type) { case *d.Box: b.Area(1) } }\n`, 0);
