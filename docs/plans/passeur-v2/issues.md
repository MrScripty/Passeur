# Issues

| ID | Severity | Issue | Disposition |
| --- | --- | --- | --- |
| I1 | low | Kotlin, Zig, Odin and Lua have no grammar in `@vscode/tree-sitter-wasm`; version 1 parsed them. | Deferred. They get textual and file-level warnings. Revisit if collisions in those files are missed in practice. |
| I2 | low | `node:sqlite` is still marked experimental in Node 24. | Accepted. Its use is confined to `src/store.ts`. |
