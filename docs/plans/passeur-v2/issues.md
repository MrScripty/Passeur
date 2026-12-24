# Issues

| ID | Severity | Issue | Disposition |
| --- | --- | --- | --- |
| I1 | low | Kotlin, Zig, Odin and Lua have no grammar in `@vscode/tree-sitter-wasm`; version 1 parsed them. | Resolved. The grammars are vendored in `grammars/`, unchanged from their npm packages, because those build native modules on installation. |
| I2 | low | `node:sqlite` is still marked experimental in Node 24. | Accepted. Its use is confined to `src/store.ts`. |
| I3 | medium | Names were matched without resolving imports, so `changed-dependency` could name an unrelated symbol or miss a renamed import. | Resolved. See [resolution evidence](#i3). |
| I4 | low | CI has no agent programs, so `npm run test:agents` runs only on request. | Accepted. `AGENTS.md` says when to run it. |
| I5 | low | On a busy machine the slowest comparison of the replay below took 38 s and held up its runner for 8 s at a time. | Accepted. The median was 0.6 s, and only merges of hundreds of files come near it. |

## I3

How the resolution was checked on 2026-12-23, besides the tests in `tests/overlap`:

- **Against compilers.** Every name in two Rust repositories was resolved and compared with rust-analyzer. 164,785
  agree and 26 differ. In those the code names a trait's member, or a type's own associated type, and rust-analyzer goes
  to the other end of the same relation. In a sample of 6,000 names of a Python repository, 5,991 agree with jedi and 7
  differ, where jedi takes `x[k] = v` or a comparable assignment for a definition of `x`. No name that exists in the
  Rust repositories is called missing.
- **Against history.** 1,722 pairs of merged branches in 13 repositories were compared as if they were running tasks.
  There were five `changed-dependency` warnings. Each was checked in the merged source, and each is a real break.
- **By hand only.** C# and shell were checked by reading samples from real repositories. For Go, Java, Kotlin, C, C++,
  Zig, Odin, Ruby, PHP and Lua there was no real code at hand. Their import rules were removed in M11 for that reason;
  they are in Git history at `b3376a9` if one of these languages comes into use.

The replay found false warnings while this was built, and they decided the present rules: a type that is written
differently proves nothing, a use is judged as it reads after the merge, and the changer's own code is taken to work.
