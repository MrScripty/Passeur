import { spawnSync } from "node:child_process";

const works = spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;
// CI installs it, so there a missing sandbox is a mistake and not a reason to skip.
if (!works && process.env.CI) throw new Error("bwrap does not work here");

/** For tests that need a working sandbox. */
export const skip: string | false = works ? false : "bwrap does not work here";
