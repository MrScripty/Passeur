---
name: passeur
description: Delegate coding or review tasks to other agents through the Passeur MCP tools, act on collision warnings, and integrate the results. Use when work splits into independent parts, or when a second agent should review something.
---

# Delegating with Passeur

## Before submitting

- Commit first. A task starts from your current commit and does not see uncommitted changes.
- Split by outcome, so that each task can be merged alone. Settle shared interfaces yourself, commit them, then
  submit the tasks that build on them.
- The agent sees only your prompt and the repository. Give the goal, the limits, the files that matter and how to
  check the work. By default its commands have no network, and dependencies are only installed in a new
  worktree if the user has configured `setup` for the repository.

## While tasks run

- Call `wait` with the last `cursor` until nothing is active. Do your own work between calls if you have any.
- On a warning, decide which task should give way:

  | Warning | Usual answer |
  | --- | --- |
  | `conflict` | Merge one task first, then `respond` to the other with `update: true` and what to look out for. |
  | `changed-dependency` | The same. The task using the old form then has the new one in its worktree. |
  | `broken-merge` | The same. Pass on the output of the failing check. |

  `respond` works only between turns. If going on would be wasted, `cancel` and then `respond`: the work and
  the session are kept.

## When a turn ends

- `done` means the agent stopped by itself, not that the work is right. Read the message; it may be a question.
- `failed`, `cancelled` and `lost` tasks keep their work too. `respond` continues them.
- `check` appears if the user configured one. If it fails on this work, `respond` with the output before you review.
- Read `git diff <base>...<branch>`, merge it yourself, and test the merged result.
- `finalize` as `integrated` after merging, or as `archived` to keep work you are not merging.
