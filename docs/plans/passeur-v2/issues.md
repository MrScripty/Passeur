# Issues

| ID | Severity | Issue | Disposition |
| --- | --- | --- | --- |
| I1 | low | Kotlin, Zig, Odin and Lua have no grammar in `@vscode/tree-sitter-wasm`; version 1 parsed them. | Resolved. The grammars are vendored in `grammars/`, unchanged from their npm packages, because those build native modules on installation. |
| I2 | low | `node:sqlite` is still marked experimental in Node 24. | Accepted. Its use is confined to `src/store.ts`. |
| I3 | medium | Names are matched without resolving imports, so `changed-dependency` can name an unrelated symbol or miss a renamed import. | Accepted and documented. Over 95 diverged merges in four real repositories it gave 12 such warnings, too few to be a burden. |
| I4 | low | CI has no agent programs, so `npm run test:agents` runs only on request. | Accepted. `AGENTS.md` says when to run it. |
