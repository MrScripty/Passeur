import { breaks, type Files } from "../../support/overlap.ts";

const D =
  "export function size(a: number) { return a; }\nexport class Box {\n  constructor(a: number) {}\n  area(k: number) { return k; }\n}\nexport interface P { a: number }\nexport const build = () => new Box(1);\nexport default function dflt(a: number) {}\n";
const L = D.replace("size(a: number)", "size(a: number, b: string)")
  .replace("area(k: number)", "area(k: number, m: string)")
  .replace("constructor(a: number)", "constructor(a: number, z: string)")
  .replace("new Box(1)", 'new Box(1, "")')
  .replace("{ a: number }", "{ a: number; b: string }")
  .replace("dflt(a: number)", "dflt(a: number, b: number)");
const t = (n: string, use: string, e: number, base: Files = {}, left: Files = {}, path = "src/u.ts") =>
  breaks(n, e, { "src/def.ts": D, [path]: "\n", ...base }, { "src/def.ts": L, ...left }, { [path]: use });

t("import", 'import { size } from "./def";\nsize(1);\n', 1);
t("js ext", 'import { size as s } from "./def.js";\ns(1);\n', 1);
t("ns", 'import * as d from "./def";\nd.size(1);\n', 1);
t("default", 'import x from "./def";\nx(1);\n', 0);
t("barrel", 'import { size } from "./index";\nsize(1);\n', 1, { "src/index.ts": 'export * from "./def";\n' });
t("inferred receiver", 'import { build } from "./def";\nconst b = build();\nb.area(1);\n', 1);
t("ctor", 'import { Box } from "./def";\nnew Box(1);\n', 1);
t("type only use of class", 'import { Box } from "./def";\nexport function f(b: Box) {}\n', 0);
t("literal", 'import type { P } from "./def";\nconst p: P = { a: 1 };\n', 1);
t("implements", 'import type { P } from "./def";\nclass Q implements P { a = 1 }\n', 1);
t("destructure", 'import { build } from "./def";\nconst { area } = build();\narea(1);\n', 0);
t("paths", 'import { size } from "@/def";\nsize(1);\n', 1, {
  "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
});
t(
  "sveltekit",
  '<script lang="ts">\nimport { size } from "$lib/d";\nsize(1);\n</script>\n',
  1,
  { "svelte.config.js": "export default {};\n", "src/lib/d.ts": 'export { size } from "../def";\n' },
  {},
  "src/U.svelte",
);
t("workspace", 'import { size } from "@me/d";\nsize(1);\n', 1, {
  "package.json": '{"workspaces":["p/*"]}',
  "p/d/package.json": '{"name":"@me/d","main":"index.ts"}',
  "p/d/index.ts": 'export * from "../../src/def";\n',
});
t(
  "commonjs",
  'const c = require("./c");\nc.size(1);\n',
  1,
  { "src/c.js": "function size(a) {}\nmodule.exports = { size };\n" },
  { "src/c.js": "module.exports = {};\n" },
  "src/u.js",
);
t("external", 'import { size } from "lodash";\nsize(1);\n', 0);
t("shadow", "function f(size: any) { size(1); }\n", 0);
t("any receiver", "function f(b: any) { b.area(1); }\n", 0);
t("other class", "class C { area(k: number) {} }\nnew C().area(1);\n", 0);
t("structural other iface", "interface O { area(k: number): number }\ndeclare const o: O;\no.area(1);\n", 0);
t(
  "optional",
  'import { size } from "./def";\nsize(1);\n',
  0,
  {},
  { "src/def.ts": D.replace("size(a: number)", "size(a: number, b?: string, ...c: any[])") },
);
t(
  "rename param",
  'import { size } from "./def";\nsize(1);\n',
  0,
  {},
  { "src/def.ts": D.replace("size(a: number) { return a", "size(q: number) { return q") },
);
t(
  "moved+reexport",
  'import { size } from "./def";\nsize(1);\n',
  0,
  {},
  { "src/def.ts": 'export { size } from "./new";\n', "src/new.ts": D },
);
t(
  "moved",
  'import { size } from "./def";\nsize(1);\n',
  1,
  {},
  {
    "src/def.ts": D.replace(/.*size.*\n/, ""),
    "src/new.ts": "export function size(a: number) { return a; }\n",
  },
);
t("file gone", 'import { size } from "./def";\nsize(1);\n', 1, {}, { "src/def.ts": null });
t(
  "removed but external star",
  'import { size } from "./def";\nsize(1);\n',
  0,
  {},
  { "src/def.ts": 'export * from "lodash";\n' },
);
t(
  "optional prop",
  'import type { P } from "./def";\nconst p: P = { a: 1 };\n',
  0,
  {},
  { "src/def.ts": D.replace("{ a: number }", "{ a: number; b?: string }") },
);
