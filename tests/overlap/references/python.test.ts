import { breaks, type Files } from "../../support/overlap.ts";

const D =
  "def size(a):\n    return a\n\nclass Box:\n    def __init__(self, a):\n        self.a = a\n    def area(self, k):\n        return k\n    @staticmethod\n    def make(x) -> 'Box':\n        return Box(1)\n\ndef build(n) -> Box:\n    return Box(n)\n";
const L = D.replace("size(a)", "size(a, b)")
  .replace("area(self, k)", "area(self, k, m)")
  .replace("__init__(self, a)", "__init__(self, a, z)")
  .replace("Box(1)", "Box(1, 2)")
  .replace("Box(n)", "Box(n, 2)");
const t = (n: string, use: string, e: number, base: Files = {}, left: Files = {}, path = "app/u.py") =>
  breaks(
    n,
    e,
    { "app/__init__.py": "", "app/defs.py": D, [path]: "x = 1\n", ...base },
    { "app/defs.py": L, ...left },
    { [path]: use },
  );

t("from import", "from app.defs import size\nsize(1)\n", 1);
t("relative", "from .defs import size as s\ndef f():\n    return s(1)\n", 1);
t("module attr", "from app import defs\ndefs.size(1)\n", 1);
t("import as", "import app.defs as d\nd.size(1)\n", 1);
t("dotted", "import app.defs\napp.defs.size(1)\n", 1);
t("typed receiver", "from .defs import Box\ndef f(b: Box):\n    return b.area(1)\n", 1);
t(
  "constructed receiver + ctor",
  "from .defs import Box\ndef f():\n    b = Box(1)\n    return b.area(1)\n",
  2,
);
t("returned receiver", "from .defs import build\ndef f():\n    b = build(1)\n    return b.area(1)\n", 1);
t(
  "self attribute",
  "from .defs import build\nclass U:\n    def __init__(self):\n        self.b = build(1)\n    def g(self):\n        return self.b.area(1)\n",
  1,
);
t("inherited", "from .defs import Box\nclass S(Box):\n    pass\ndef f(s: S):\n    return s.area(1)\n", 1);
t("reexport", "from app.api import size\nsize(1)\n", 1, { "app/api.py": "from .defs import size\n" });
t("wildcard", "from .defs import *\nsize(1)\n", 1);
t("shadow param", "from .defs import size\ndef f(size):\n    return size(1)\n", 0);
t("same name elsewhere", "from .other import size\nsize(1)\n", 0, { "app/other.py": "def size(a): pass\n" });
t("local def", "def size(a): pass\nsize(1)\n", 0);
t("external", "from numpy import size\nsize(1)\n", 0);
t("untyped receiver", "def f(b):\n    return b.area(1)\n", 0);
t("mention only", "size = 3\nprint(size)\n", 0);
t("wild external", "from numpy import *\nfrom .defs import *\nsize(1)\n", 0);
t(
  "optional param",
  "from .defs import size\nsize(1)\n",
  0,
  {},
  { "app/defs.py": D.replace("size(a)", "size(a, b=1)") },
);
t(
  "moved with reexport",
  "from .defs import size\nsize(1)\n",
  0,
  {},
  { "app/defs.py": "from .new import size\n", "app/new.py": "def size(a):\n    return a\n" },
);
t(
  "moved",
  "from .defs import size\nsize(1)\n",
  1,
  {},
  { "app/defs.py": "x = 1\n", "app/new.py": "def size(a):\n    return a\n" },
);
t(
  "module to package",
  "from .defs import size\nsize(1)\n",
  0,
  {},
  { "app/defs.py": null, "app/defs/__init__.py": D },
);
t("module gone", "from .defs import size\nsize(1)\n", 1, {}, { "app/defs.py": null });
t("with tuple", "from .defs import size\ndef f(o):\n    with o() as (size, b):\n        return size(1)\n", 0);
t(
  "rebound",
  "from .defs import Box, build\ndef f(o):\n    b = build(1)\n    b = o\n    return b.area(1)\n",
  0,
);
t(
  "one alias for two modules",
  "def f():\n    import app.defs as d\n    return d.size(1)\ndef g():\n    import app.other as d\n    return d.size(1)\n",
  0,
  { "app/other.py": "def size(a):\n    return a\n" },
);
t("module attribute", "from app import defs\nprint(defs.__file__)\n", 0);
