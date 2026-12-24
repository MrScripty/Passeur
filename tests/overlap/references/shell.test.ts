import { breaks, type Files } from "../../support/overlap.ts";

const mk =
  (dp: string, up: string, D: string, L: string, B: Files = {}) =>
  (n: string, use: string, e: number, base: Files = {}, left: Files = {}) =>
    breaks(n, e, { [dp]: D, [up]: "\n", ...B, ...base }, { [dp]: L, ...left }, { [up]: use });
const s = mk(
  "lib/x.sh",
  "u.sh",
  "size() {\n  echo 1\n}\nother() {\n  echo 2\n}\n",
  "other() {\n  echo 2\n}\n",
);

s("sh source", ". ./lib/x.sh\nsize 1\n", 1);
s("sh dirname", 'source "$(dirname "$0")/lib/x.sh"\nsize 1\n', 1);
s("sh not sourced", "size 1\n", 0);
s("sh argument", ". ./lib/x.sh\necho size\n", 0);
s("sh kept", ". ./lib/x.sh\nother 1\n", 0);
