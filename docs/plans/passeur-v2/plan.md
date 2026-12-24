# Passeur 2

| Field | Value |
| --- | --- |
| Status | `Active` |
| Acceptance | `pending` |
| Operation | `start`, requested by the maintainer on 2026-12-23 |
| Current phase | Second extension, requested on 2026-12-23: rely on the project's own checks instead of on more analysis |
| Next slice | None; A8 and A10 need the maintainer |
| Branch | `v2`, integration branch from `main` at `46863a2`. Each milestone is one pull request into `v2`. The maintainer decides if and when `v2` reaches `main`. |
| Issues | [issues.md](issues.md) |

## Objective

A caller hands a coding task to another agent and gets a commit back. Tasks survive the caller, run in
their own worktrees, and the caller is warned when tasks collide, including collisions Git merges cleanly.

Out of scope: choosing or splitting tasks, merging into the caller's branches, agents negotiating with each other, isolating agents from credentials, and platforms other than Linux.

## Why replace version 1

Version 1 completed 2 of the 21 tasks in the maintainer's default state directory. Its causes shaped
these decisions: rejected final reports, workers that could not or did not commit, nested permission
prompts nobody could answer, and services refusing clients from another build.

## Decisions

1. **SQLite is the coordinator; there is no service.** Each task has one detached runner process. The
   caller, runners and CLI share `passeur.db`. Queue limits and state changes are transactions.
   `node:sqlite` needs Node 24 and no native package.
2. **Agents run headless, one turn per process** (`codex exec`, `muse exec`). A turn ends when the
   agent's terminal event has arrived and its processes are gone. The final message is information for the
   caller and is never parsed. A question is simply a finished turn; `respond` resumes the same session.
3. **Passeur commits, workers do not.** Codex's sandbox denies writes to a linked worktree's Git
   directory (observed on 0.179.0), and Passeur needs snapshots of running work anyway. Repository hooks
   do not run on these commits; they gate integration, where the caller works.
4. **Policy is fixed at submission.** The agent's own sandbox confines it, or Passeur's if it has none
   (OpenCode, observed on 2.4.4), and anything needing approval is refused rather than asked.
5. **A dead runner is visible.** Processes are identified by PID and start time, and every agent process
   carries its task ID in its environment, so leftovers can be found and stopped.
6. **Collisions come from Git trees and symbols.** Runners snapshot running work and compare it with other
   tasks and the target branch: `git merge-tree` for textual conflicts, Tree-sitter for changes to the same
   symbol and for new code using a symbol another task changed. Parsers are WASM; other file types fall
   back to file-level overlap. A use is followed through imports and types to its definition, in the merged
   files too, and what cannot be proven is left out: a wrong warning costs trust in all of them.
7. **Six tools:** submit, wait, respond, cancel, result, finalize.
8. **What is not proven is not a warning.** `same-symbol` and `same-file` fired hundreds of times over the 1,722 past
   merges of [I3](issues.md#i3), against five proven breaks. They are listed in a result and wake no one.
9. **The project's own check decides whether merged work fits.** The maintainer names a setup and a check command per
   repository in Passeur's configuration, never in the repository, where a worker could change it. Passeur runs
   them confined. The symbol analysis stays as the early hint, and grows no further: import rules exist only for
   languages the maintainer's repositories use.
10. **Version 1 state is left alone.** Version 2 uses its own directories. It neither reads nor deletes
   version 1 tasks, worktrees or configuration; version 1 stays available at `46863a2`.
11. **Pumas Library is a source of models, not an agent.** It serves an OpenAI chat endpoint, which OpenCode
   speaks and Codex, Claude Code and Muse do not. The `pumas` agent is OpenCode with a provider Passeur
   finds through `pumas-rpc`, checked against the 0.9.0 contract.

## Composed-design review: applicable

- **Concerns and owners.** `store` owns durable state and transitions; `git` owns worktrees and snapshots;
  `agents` owns each CLI's arguments and events; `processes` owns process identity and stopping; `runner`
  owns a turn's lifetime; `overlap` owns comparison; `commands` runs what the user configured; `checks` owns what is checked and
  whose fault a failure is; `operations` owns what callers may do; `mcp` and `cli`
  only present it.
- **Necessary interleaving.** Stopping an agent's processes must precede the final snapshot. The runner
  holds that ordering, and recovery of a dead runner reuses the same function.
- **What callers know.** Task IDs, states, and a branch to merge. Not processes, sessions or worktrees.
- **Representative changes.** A new agent touches `agents`. A new language touches one table in `overlap`
  and one file of rules.
  A new tool touches `operations` and `mcp`. A storage change touches `store`.
- **Independence.** `overlap` works on two commits and knows nothing of tasks. A failure there is recorded
  and never affects a task's outcome.
- **Deletion test.** Removing `overlap` leaves working delegation. Removing any other module pushes its
  rules into its callers.
- **Retained machinery.** One database schema version, reached by migration. No protocol, service, lease or generation versions.

## Acceptance

| ID | Claim | Kind | Environment | Status |
| --- | --- | --- | --- | --- |
| A1 | Submit, wait, result and finalize work through a real MCP client and a real detached runner | user-workflow | simulated agent | passed: `tests/system/tools.test.ts` |
| A2 | A task finishes after its caller exits | system | simulated agent | passed: `tests/system/tools.test.ts` |
| A3 | Cancel leaves no agent process running; a killed runner is reported and its work kept | system | simulated agent | passed: `tests/system/{stopping,recovery}.test.ts` |
| A4 | Uncommitted, committed and malformed-message work is always returned as a commit | system | simulated agent | passed: `tests/system/results.test.ts` |
| A5 | Semantic collisions that `git merge-tree` accepts are reported for every language with import rules | integration | not-applicable | passed: `tests/overlap` |
| A11 | A name is only taken for the definition it refers to | integration | representative | see [resolution evidence](issues.md#i3) |
| A6 | Every agent program starts, confines commands and editing tools, finishes, fails and resumes as `agents` expects | contract | installed CLIs, no account | passed: `npm run test:agents`, codex-cli 0.179.0, Claude Code 2.1.357, Muse Code 1.5.4 and OpenCode 2.4.4 |
| A12 | A worktree is set up before its first turn, and a failing setup is reported instead of worked around | system | simulated agent | passed: `tests/system/setup.test.ts` |
| A13 | A task can continue on top of what has been merged since, conflicts included, and never leaves a branch that would merge conflict markers | system | simulated agent | passed: `tests/system/update.test.ts` |
| A14 | Work that passes alone and fails merged is reported, and nothing else is | system | simulated agent, representative sandbox | passed: `tests/system/{checks,broken-merge}.test.ts` |
| A7 | The packed package installs and serves MCP | release-artifact | representative | passed: `npm run test:package` |
| A8 | Real tasks finish and produce the requested commit, for each agent with an account | user-workflow | required-real, needs the maintainer's accounts | pending |
| A9 | The running Pumas Library and its model are found, or what is missing is named | contract | `pumas-rpc` 0.9.0 | passed without a loaded model, against the CI build of `f3b10746`; the rest in `tests/unit/pumas.test.ts` |
| A10 | A task completes on a model Pumas Library serves | user-workflow | required-real, needs a loaded model | pending |

## Milestones

| ID | Goal | Write set | State |
| --- | --- | --- | --- |
| M1 | Clean base: plan, package, hooks, CI | everything outside `src/` modules below | `Done` |
| M2 | Durable tasks and Git snapshots | `src/store.ts`, `src/git.ts`, `src/paths.ts` | `Done` |
| M3 | Agents run, stop, queue and recover | `src/agents.ts`, `src/processes.ts`, `src/runner.ts`, `src/config.ts` | `Done` |
| M4 | Collision warnings | `src/overlap/` | `Done` |
| M5 | Six tools, CLI, live warnings | `src/operations.ts`, `src/mcp.ts`, `src/cli.ts` | `Done` |
| M6 | Documentation, usage skill and acceptance | `README.md`, `docs/`, `.agents/` | `Done` |
| M7 | Claude Code, OpenCode and Pumas Library | `src/agents/`, `src/agents.ts`, `src/sandbox.ts`, `src/config.ts` | `Done` |
| M8 | Kotlin, Lua, Odin and Zig | `grammars/`, `src/overlap/` | `Done` |
| M9 | Warnings follow imports and never guess | `src/overlap/` | `Done` |
| M10 | Only proven collisions are warnings | `src/operations.ts`, `src/mcp.ts` | `Done` |
| M11 | Import rules only for languages in use | `src/overlap/` | `Done` |
| M12 | New worktrees are set up | `src/config.ts`, `src/commands.ts`, `src/runner.ts`, `src/store.ts` | `Done` |
| M13 | `respond` can bring in the target branch | `src/git.ts`, `src/runner.ts`, `src/store.ts`, `src/operations.ts`, `src/mcp.ts` | `Done` |
| M14 | Merged work is checked with the project's own command | `src/checks.ts`, `src/runner.ts`, `src/store.ts`, `src/overlap/refresh.ts` | `Done` |

Every milestone passes `npm run check` and `npm test` locally and in CI before it merges.

## Re-plan when

- an agent CLI cannot run headless, resume, or confine writes;
- `node:sqlite` cannot serialize the queue under concurrent runners; or
- collision warnings prove too noisy to act on.
