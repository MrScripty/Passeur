#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { paths } from "./paths.ts";
import { runTask } from "./runner.ts";
import { Store } from "./store.ts";
import { VERSION } from "./version.ts";

const [command, argument] = process.argv.slice(2);
if (command === "--version") console.log(VERSION);
else if (command === "run-task" && argument) {
  const store = new Store(paths.database());
  await runTask(store, argument);
  store.close();
} else {
  console.error("usage: passeur --version");
  process.exitCode = 2;
}
