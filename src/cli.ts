#!/usr/bin/env node
import { VERSION } from "./version.ts";

if (process.argv[2] === "--version") console.log(VERSION);
else {
  console.error("usage: passeur --version");
  process.exitCode = 2;
}
