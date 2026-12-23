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
| `respond` | Continues a task in the same agent session: an answer, a correction, more work. |
| `cancel` | Stops the agent and everything it started. Its work so far is kept. |
| `result` | Gives the agent's message, branch, changed files and current warnings. |
| `finalize` | Removes the worktree and branch once the work is merged, or archives it. |

Tasks belong to the repository, not to the session that submitted them. They keep running if that session
ends, and any later session can pick them up. `passeur list` shows them in a terminal.

You merge. Passeur never merges, pushes or runs your tests.

## Warnings

| Kind | Meaning |
| --- | --- |
| `conflict` | Git cannot merge a file. Lists the functions and types both sides changed in it. |
| `same-symbol` | Both changed the same function or type, in places Git merges cleanly. |
| `changed-dependency` | One changed the signature of something, moved it or removed it, and the other added code using it. |
| `same-file` | Both changed a file whose language Passeur does not parse. |

For example:

```text
changed-dependency: src/area.js area
  "Add height" changes it: `export function area(w)` → `export function area(w, h)`. "Add room" adds code using that name in src/app.js (room).
```

Running tasks are compared every 30 seconds with every other open task and with the branch they are meant for.
Symbols are read in TypeScript, JavaScript, Svelte, Vue, Python, Rust, Go, Java, C#, C, C++, Ruby, PHP and shell.

Names are matched by spelling and visibility, without resolving imports. A warning can therefore point at an
unrelated symbol of the same name, and one that is reached only through a renamed import is missed. A
change inside a function's body is not reported to its new callers. No warnings does not mean the work fits
together: test the merged result.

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

If you list `agents`, only those are available.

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
