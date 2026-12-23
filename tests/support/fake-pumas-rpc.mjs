#!/usr/bin/env node
/** Stands in for `pumas-rpc`: answers as described by the JSON file named in FAKE_PUMAS. */
import { readFileSync } from "node:fs";

const [question, , root] = process.argv.slice(2);
const { libraries, describe } = JSON.parse(readFileSync(process.env.FAKE_PUMAS, "utf8"));
if (question === "--discover-local") {
  console.log(JSON.stringify({ cli_schema_version: 1, registry_state: "observed", libraries }));
} else if (question === "--describe-local-http" && describe[root]) {
  console.log(JSON.stringify(describe[root]));
} else {
  console.error("Error: selected library has no live HTTP owner");
  process.exitCode = 1;
}
