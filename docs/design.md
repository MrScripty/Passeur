# Design

## One database, one process per turn

```text
caller ── passeur mcp ──┐
                        ├── passeur.db ── tasks, queue, warnings
runner (one per turn) ──┘
   └── the agent's program, in the task's worktree
```

There is no service. `submit` adds a worktree and a row, and starts a detached runner. The runner waits for a
free slot, runs the agent's program once, stops everything the agent started, commits the files and settles the
task. Every rule involving more than one process is a transaction in [`src/store.ts`](../src/store.ts).

Every task state is one of `queued`, `running`, `done`, `failed`, `cancelled`, `lost` or `closed`. `respond`
queues another turn from any state except the first two and `closed`.

| Module | Owns |
| --- | --- |
| `store` | Durable state and every transition |
| `git` | Worktrees, snapshots and whether work is integrated |
| `processes` | Process identity and stopping |
| `agents`, `agents/` | Which agents exist; each program's arguments and events |
| `sandbox` | Confining an agent that has no sandbox |
| `runner` | One turn from slot to commit, and recovery |
| `overlap/` | Comparing two commits |
| `operations` | What callers may do |
| `mcp`, `cli` | Presentation |

## Rules worth knowing before changing something

**The outcome comes from evidence.** A turn is done when the agent's event stream reports its end and its processes
are gone. Its last message is passed on, never parsed: whatever it says, the files are committed.

**Passeur commits.** Codex's sandbox denies writes to a linked worktree's Git directory, and Muse's masks some
paths so that `git add --all` fails. Neither has to work for the result to be a commit.

**Every agent is confined, commands and editing tools alike.** An agent with its own sandbox uses it, and must refuse to
start without it. OpenCode has none, so it runs in two: the program in one that can write the worktree and its own data
and reach its model, its shell in another without that data or the network.

**Pumas Library is asked every turn.** `pumas-rpc` names the running library, and its answer identifies that exact
instance on every request, so a restarted library refuses instead of answering for another. Passeur never starts it.

**The worktree is not trusted.** A worker can replace its `.git` file, so Git's directory is always derived from the
repository, never read from the worktree, and hooks and file monitors are off.

**Work is not deleted.** `finalize` first commits anything left in the worktree. It refuses if Git cannot keep a
file, and refuses `integrated` unless merging the branch into the target would change nothing. Ignored files are the
exception: they go with the worktree.

**A dead process is recognised, not assumed.** Processes are identified by boot, PID and start time. Agent processes
carry their task's ID in their environment. Any process that uses Passeur settles tasks whose runner has died as
`lost`, after stopping what was left. If something will not stop, the task says so. A process that both clears its
environment and detaches from its parent before a stop is not found.

**Warnings never affect outcomes.** A failed comparison is recorded in `warnings_incomplete`.

## Adding things

- **An agent:** add an adapter in [`src/agents/`](../src/agents) and its type in `src/config.ts`. It needs a program
  that runs one prompt without a terminal, prints JSON events and resumes a session. If it does not confine itself, use
  `src/sandbox.ts`. Cover it with
  [`agentContract`](../tests/support/agent-contract.ts), which runs the real program against a fake model.
- **A language:** add it to [`src/overlap/languages.ts`](../src/overlap/languages.ts) and to the two tables in `tests/overlap`. A grammar
  that `@vscode/tree-sitter-wasm` lacks goes in [`grammars/`](../grammars/README.md).
- **A database column:** raise `SCHEMA_VERSION` in `src/store.ts` and migrate from the previous version.

## Why version 1 was replaced

Version 1 ran a service per repository with leases, elections and JSON state, spoke each agent's interactive
protocol, required a structured final report and relayed approval prompts. Most of its real tasks failed for
reasons unrelated to the work: an unparsable report, a commit the sandbox blocked, a prompt nobody could answer, or
a service from another build. Its worker messaging, credential relays and blinded reviews are not carried over.
