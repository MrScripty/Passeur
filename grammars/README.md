# Vendored grammars

Tree-sitter grammars for languages that `@vscode/tree-sitter-wasm` does not include. Each file is copied unchanged from
the npm package named here. The packages themselves are not dependencies because they bring generated C sources and build
native modules on installation. All are MIT; the licences are in [`licenses/`](licenses).

| File | Package | SHA-256 |
| --- | --- | --- |
| `tree-sitter-kotlin.wasm` | `@tree-sitter-grammars/tree-sitter-kotlin` 1.1.0 | `7009d69453bc8735e438b2818a633efb21c88f99782769abba60dffedfab73f7` |
| `tree-sitter-lua.wasm` | `@tree-sitter-grammars/tree-sitter-lua` 0.4.1 | `6d95607fc7d78964cfdf065ccb1ba76be5ed217c5ec0d0a3cace13c59fa1ae43` |
| `tree-sitter-odin.wasm` | `tree-sitter-odin` 1.3.0 | `4a3c9f50ac2356d2284d26e92322c554b276ad6bf6bce87a8594cff95d2ed6f1` |
| `tree-sitter-zig.wasm` | `@tree-sitter-grammars/tree-sitter-zig` 1.1.2 | `54b3b83dd9c62da5815f06132bc3fc914d9dcc780370b32416446a0b7969e8c6` |

A test checks the sums. To replace a grammar, copy the new file and its licence, and update this table.
