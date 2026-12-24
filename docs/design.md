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
| `sandbox` | Confining what has no sandbox of its own, and the environment it sees |
| `commands` | Running a repository's configured commands |
| `checks` | What to check finished work with, and whose fault a failure is |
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

**Configured commands are the user's, their content is not.** `npm ci` is named in Passeur's configuration but runs what the
repository says, which another agent may have written. So such commands are confined as well, and the repository's Git
directory is read-only to them. Their processes carry the task's ID and are stopped with it.

**Pumas Library is asked every turn.** `pumas-rpc` names the running library, and its answer identifies that exact
instance on every request, so a restarted library refuses instead of answering for another. Passeur never starts it.

**The worktree is not trusted.** A worker can replace its `.git` file, so Git's directory is always derived from the
repository, never read from the worktree, and hooks and file monitors are off.

**Work is not deleted.** `finalize` first commits anything left in the worktree. It refuses if Git cannot keep a
file, and refuses `integrated` unless merging the branch into the target would change nothing. Ignored files are the
exception: they go with the worktree.

**A failed check is attributed before it is reported.** `checks` stores each outcome under the files' tree and the
commands used, so nothing is checked twice, and a warning is derived from three results: both sides passed and their merge
failed. The merge must fail again from a clean worktree, and one side must then still pass, or the failure is `unstable`:
a flaky test, a stale build or a service that went away. A failing `setup` and a timeout prove nothing. Of two finished
tasks, the one that ended later checks the pair. The task stays `running` until then, so that whoever waits for it learns
of the warning with the result, but `ended` is set, and if the runner dies the finished work is still `done`.

**Conflict markers are never recorded as merged.** `respond` with `update` leaves conflicts in the worktree's files for
the agent. If markers remain when its turn ends, they are committed, since work is always kept, but the commit does not
name the target as a parent. Git therefore still sees the conflict. The files of a merge are written before anything
records it, so an interruption can lose the record but not the target's changes. Ignored files are not overwritten.

**A dead process is recognised, not assumed.** Processes are identified by boot, PID and start time. Agent processes
carry their task's ID in their environment. Any process that uses Passeur settles tasks whose runner has died as
`lost`, after stopping what was left. If something will not stop, the task says so. A process that both clears its
environment and detaches from its parent before a stop is not found.

**A warning is proven or not given.** Changes to the same symbol or file that Git merges cleanly prove nothing, so they
are only listed in a task's result and wake no one. For the rest, `overlap/broken` looks at the uses one side added, and
resolves each in the base, in that side's commit and in the merged tree. It warns if the use led to a symbol that the
other side changed and, once merged, leads to nothing or to a definition it does not fit. A lookup has three answers:
found, certainly gone, or unknown. Only the first two can lead to a warning. Whatever a language's rules do not recognise is unknown, including a
position in the syntax where a name might be defined, so a gap in the rules costs a warning rather than inventing one.

Whether a use still fits is decided in `overlap/contract` from what the use shows, as it reads in the merged file:
how many arguments it gives and which it names, which fields it writes, which member it takes from the result. Two
types that are written differently prove nothing, since languages convert, infer and alias them. As a last check the
other side's own code is taken to work: if it uses the symbol in a way that would be called broken, there is no
warning.

**Two resolvers.** TypeScript, JavaScript, Svelte and Vue are resolved by the TypeScript compiler, reading files from Git
instead of the disk. That is why `typescript` is a runtime dependency: inferring types is most of what those languages
need, and nothing smaller does it. It is loaded only when needed. For the other languages the choice was between their
own language servers, which need toolchains and a checkout that builds, and rules over the syntax already parsed. The
rules in `overlap/rules/` need neither, at the price of more unknowns.

**Warnings never affect outcomes.** A failed comparison is recorded in `warnings_incomplete`.

## Adding things

- **An agent:** add an adapter in [`src/agents/`](../src/agents) and its type in `src/config.ts`. It needs a program
  that runs one prompt without a terminal, prints JSON events and resumes a session. If it does not confine itself, use
  `src/sandbox.ts`. Cover it with
  [`agentContract`](../tests/support/agent-contract.ts), which runs the real program against a fake model.
- **A language:** add it to [`src/overlap/languages.ts`](../src/overlap/languages.ts) and to the two tables in `tests/overlap`. How its
  names and imports work goes in [`src/overlap/rules/`](../src/overlap/rules), with tests in `tests/overlap/references`
  that cover what must stay silent as well as what must not. Without rules it gets no `changed-dependency` warnings. Add
  rules only for a language in use: they are the largest and most delicate part of Passeur. A grammar that
  `@vscode/tree-sitter-wasm` lacks goes in [`grammars/`](../grammars/README.md).
- **A database column:** raise `SCHEMA_VERSION` in `src/store.ts` and migrate from the previous version.

## Why version 1 was replaced

Version 1 ran a service per repository with leases, elections and JSON state, spoke each agent's interactive
protocol, required a structured final report and relayed approval prompts. Most of its real tasks failed for
reasons unrelated to the work: an unparsable report, a commit the sandbox blocked, a prompt nobody could answer, or
a service from another build. Its worker messaging, credential relays and blinded reviews are not carried over.
