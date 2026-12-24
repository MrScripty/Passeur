# Passeur

Passeur lets a coding agent hand tasks to other agents. Each task runs in its own Git worktree and comes
back as a commit on its own branch. While tasks run, Passeur compares them and warns when they collide,
including when Git would merge them without complaint.

It is an [MCP](https://modelcontextprotocol.io) server for the agent that delegates. The agents that do the
work are [Codex](https://github.com/openai/codex), [Claude Code](https://code.claude.com), Muse Code and
[OpenCode](https://opencode.ai), run through their own command-line programs and your existing logins. OpenCode
can also work on a local model served by [Pumas Library](https://github.com/MrScripty/Pumas-Library).

> Version 2 is a rewrite, still in alpha, on the `v2` branch. It does not read or change anything version 1 stored.

## Install

You need Linux, Node.js 24 or newer, Git 2.40 or newer, and at least one agent installed and logged in:

| Agent | Program | Also needs |
| --- | --- | --- |
| `codex` | `codex` | |
| `claude` | `claude` | `bwrap`, `socat` |
| `muse` | `muse` | |
| `opencode` | `opencode` 2 | `bwrap` |
| `pumas` | `opencode` 2 | `bwrap`, and Pumas Library 0.9.0 or newer, open with a chat model loaded |

```sh
git clone --branch v2 https://github.com/MrScripty/Passeur.git && cd Passeur
npm ci --ignore-scripts
npm install --global "$(npm pack --silent)"
passeur doctor
```

Then register it with the agent that will delegate:

```sh
claude mcp add passeur -- passeur mcp
codex mcp add passeur -- passeur mcp
```

## Use

| Tool | What it does |
| --- | --- |
| `submit` | Starts a task from your current commit and returns at once. |
| `wait` | Returns when a task ends its turn or a new warning appears. |
| `respond` | Continues a task in the same agent session: an answer, a correction, more work. With `update`, it first merges the target branch into the task. |
| `cancel` | Stops the agent and everything it started. Its work so far is kept. |
| `result` | Gives the agent's message, branch, changed files and current warnings. |
| `finalize` | Removes the worktree and branch once the work is merged, or archives it. |

Tasks belong to the repository, not to the session that submitted them. They keep running if that session
ends, and any later session can pick them up. `passeur list` shows them in a terminal.

You merge. Passeur never merges into your branches and never pushes.

## Warnings

| Kind | Meaning |
| --- | --- |
| `conflict` | Git cannot merge a file. Lists the functions and types both sides changed in it. |
| `changed-dependency` | One changed something so that code the other added no longer fits it, or removed or moved it. |
| `broken-merge` | Each passes your own check alone, and merged they fail it. Needs a [`check` command](#preparing-and-checking-work). |

For example:

```text
changed-dependency: src/area.ts area
  "Add height" changes it: `export function area(w: number)` → `export function area(w: number, h: number)`. "Add room" adds code using it in src/app.ts (room).
```

When both sides changed the same function or type, or the same file in a language Passeur does not parse, and Git
merges it cleanly, that is no warning, because nothing shows it is wrong. `result` lists it under `shared_changes`, as a
place to read when you merge.

To act on a warning, merge one of the two tasks, then `respond` to the other with `update`. Its agent then continues on
top of the merged work, and is told which files changed and which conflicts to resolve. Until it has removed every
conflict marker, Git still reports the conflict, so a half-resolved branch cannot be merged by accident.

Running tasks are compared every 30 seconds with every other open task and with the branch they are meant for.
Symbols are read in TypeScript, JavaScript, Svelte, Vue, Python, Rust, Go, Java, Kotlin, C#, C, C++, Zig, Odin, Ruby,
PHP, Lua and shell. `changed-dependency` needs rules for a language's imports, which exist for TypeScript, JavaScript,
Svelte, Vue, Python, Rust, C# and shell; in the others only conflicts and shared changes are found.

A `changed-dependency` warning follows the code's own imports, in both versions and in the merged files, from the use to
the definition. A shared name is not enough. If any step is uncertain, such as a value of unknown type, a second
candidate or a package from outside the repository, there is no warning. Neither is there one unless the use itself
shows that it no longer fits: it leaves out a required argument or field, names one that is gone, calls something that
was removed, or misses a new case.

So a warning can be relied on, and silence cannot. These are not reported:

- a changed parameter or result type, unless the use plainly contradicts it, because many such changes are compatible
- a changed function that is passed on instead of called
- a changed number of arguments in JavaScript and Lua, which accept any
- a change inside a function's body
- much of the code without type annotations, where values are of unknown type

A `check` command finds some of these, as far as your build and tests do. Test the merged result.

## Configure

Nothing is required. To change something, create `~/.config/passeur/config.json`:

```json
{
  "max_running": 3,
  "default_agent": "codex",
  "agents": {
    "codex": { "type": "codex" },
    "muse": { "type": "muse", "model": "your-model-id", "network": true }
  }
}
```

| Setting | Default | |
| --- | --- | --- |
| `max_running` | 2 | Tasks running at once, over all repositories. Others queue. |
| `max_minutes` | 180 | Longest turn. |
| `stop_grace_seconds` | 5 | Time to exit before being killed. |
| `overlap_seconds` | 30 | Time between comparisons of running work. |
| `default_agent` | first installed | |
| `agents.*.type` | | `codex`, `claude`, `muse`, `opencode` or `pumas`. |
| `agents.*.program` | the type | Path of the program, if it is not on `PATH`. |
| `agents.*.model` | the program's default | For OpenCode, `provider/model`. For Pumas, a served model; needed only if it serves several. |
| `agents.*.network` | `false` | Whether commands the agent runs can use the network. |
| `agents.*.args` | `[]` | Extra arguments for the program. |
| `agents.*.env` | `[]` | Names of further environment variables to pass on, such as an API key. |
| `agents.*.library` | the one that is open | For Pumas: the library's folder. |
| `agents.*.pumas_rpc` | on `PATH`, or from the desktop package | For Pumas: path of `pumas-rpc`. |
| `repositories` | none | What Passeur runs for a repository, by the path of any checkout. See below. |

If you list `agents`, only those are available.

### Preparing and checking work

A new worktree has no installed dependencies, so an agent often cannot build or test in it. Name a command that
prepares it, and one that tells whether work is sound:

```json
{
  "repositories": {
    "~/code/shop": { "setup": "npm ci", "check": "npm run build && npm test" }
  }
}
```

| Setting | Default | |
| --- | --- | --- |
| `setup` | none | Runs in a task's worktree before the agent first starts. |
| `setup_writes` | `[]` | Directories outside the worktree it may write, such as a package manager's cache. |
| `check` | none | Runs on finished work. Succeeds if the work is sound. |
| `check_network` | `false` | Whether `check` can use the network. |
| `max_minutes` | 30 | Longest run of a command. |

**`setup`** must leave nothing that Git would commit. If it fails, the agent is not started, and the task says why.

**`check`** runs when an agent finishes, on its work merged into the target branch, and then merged with each of the
five other tasks that finished last. This happens in a worktree of its own, where `setup` runs first. The task stays
`running` meanwhile and keeps its slot. The outcome is in the task's `check`: whether the work passes, fails, or cannot
be judged because the target already fails. A failure becomes a `broken-merge` warning only if both sides pass alone and
the merge fails twice, the second time from a clean worktree, with one side passing again afterwards. `cancel` during a
check stops the check and keeps the finished work.

Both run in [Bubblewrap](https://github.com/containers/bubblewrap) and can write only to the worktree and temporary
directories. If your build tool needs a cache it can write, point it there in the command. Both run what the repository
contains, including what an agent changed in it, and `setup` has the network and can read what you can read. If that
matters to you, use a setup that runs no code from the repository, such as `npm ci --ignore-scripts`. These settings are
not read from the repository, because a delegated agent could change them there.

Codex and Claude Code run without your own settings for them, so hooks and MCP servers you added there do not
apply. OpenCode reads yours, because providers are defined there, but MCP tools are denied and a repository's
own OpenCode configuration is not loaded.

### Local models with Pumas Library

Open Pumas Library, load a chat model that can call tools, and submit with agent `pumas`. Passeur asks the running
library for its address and models before every turn, so nothing else needs setting up. `passeur doctor` shows the
model it would use, or what is missing. Pumas reports whether vLLM and SGLang models can call tools; for other
engines, such as llama.cpp, it does not, and a model that cannot will answer without changing anything.

## What confines a delegated agent

Commands an agent runs can write only to its worktree and temporary directories, and have no network unless you
allow it. Its editing tools are confined to the same places. Reviews cannot change files. Nothing prompts for
approval; what the sandbox does not allow is refused. Codex, Muse and Claude Code do this with their own sandbox.
OpenCode has none, so Passeur runs it inside [Bubblewrap](https://github.com/containers/bubblewrap): OpenCode itself
can also write its own data directories and reach its model, but the commands it runs cannot.

This guards against accidents, not against a hostile agent. It can read whatever your user can read, and it runs
with your login for that agent. Passeur gives it an ordinary login environment without the rest of your
environment variables, and does not let it delegate further. Do not merge its work unreviewed.

## Where things are

Tasks are in `~/.local/state/passeur/passeur.db`, worktrees in `worktrees/` beside it, and prompts and agent output
in `logs/`. These may contain source code and are readable only by you. Logs are kept after a task is finalized;
delete them when you like. Work finalized as archived is at `refs/passeur/archive/<task id>` in your repository.

See [the design](docs/design.md) for how it works, and [AGENTS.md](AGENTS.md) to develop it. [MIT License](LICENSE).
