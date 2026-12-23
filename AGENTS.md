# Repository instructions

Apply [MrScripty/Coding-Standards](https://github.com/MrScripty/Coding-Standards): read `CORE-STANDARDS.md`,
then `STANDARDS-ROUTER.md` and the modules it selects.

- Read [the design](docs/design.md) before changing `src`.
- Current work is governed by [the Passeur 2 plan](docs/plans/passeur-v2/plan.md).
- Run `npm ci --ignore-scripts && npm run setup` once per clone. `npm run check` and `npm test` must pass.
- After changing `src/agents.ts`, `src/agents/`, `src/sandbox.ts` or `src/runner.ts`, also run `npm run test:agents`. It needs the agent programs but
  no account.
- Source runs directly on Node 24; `npm run build` is only for packaging.
- Tests must not touch real accounts, `~/.config` or `~/.local/state`. Use the temporary directories and
  fake agents the existing tests use.
- This file grants no authority to use live agent accounts, change personal configuration or publish.
