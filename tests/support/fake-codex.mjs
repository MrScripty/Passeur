#!/usr/bin/env node
/**
 * Stands in for `codex exec --json`. The prompt is a script, one instruction per line:
 *   SH <command>   run it and wait          BG <command>  leave it running
 *   SAY <text>     final message            ECHO          report the prompt and session received
 *   FAIL <reason>  end the turn as failed   DIE           exit without ending the turn
 *   HANG           never end the turn       LINGER        end the turn but do not exit
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const say = (text) => emit({ type: "item.completed", item: { id: "i", type: "agent_message", text } });
const prompt = readFileSync(0, "utf8");
const session = args[1] === "resume" ? args.at(-2) : randomUUID();
emit({ type: "thread.started", thread_id: session });
emit({ type: "turn.started" });
let failure;
let hold = false;
for (const line of prompt.split("\n")) {
  const [verb, ...rest] = line.split(" ");
  const text = rest.join(" ");
  if (verb === "SH") spawnSync("bash", ["-c", text], { stdio: "ignore" });
  if (verb === "BG") spawn("bash", ["-c", text], { stdio: "ignore", detached: true }).unref();
  if (verb === "SAY") say(text);
  if (verb === "ECHO") say(JSON.stringify({ prompt, session, args }));
  if (verb === "FAIL") failure = text;
  if (verb === "DIE") {
    console.error("fake agent died");
    process.exit(3);
  }
  if (verb === "HANG") await new Promise((resolve) => setTimeout(resolve, 600_000));
  if (verb === "LINGER") hold = true;
}
if (failure) emit({ type: "turn.failed", error: { message: failure } });
else emit({ type: "turn.completed", usage: {} });
if (hold) setTimeout(() => {}, 600_000);
