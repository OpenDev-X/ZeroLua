# ZeroLua

**ZeroLua** is a private, modular Lua 5.1 and Luau source-code transformation and obfuscation framework combining strict TypeScript frontends and AST transforms with an embedded WebAssembly Lua processing layer (`wasmoon`).

## Capabilities

- **Independent Frontends:** Separate lexers, parsers, AST validators, and generators for **Lua 5.1** and **Luau** (supporting Luau type annotations, `type`/`export type`, `continue`, compound assignments `+=`..`//=`, `if-then-else` expressions, `@native` attributes, and interpolated backtick strings).
- **Modular Transforms:** Safe local identifier renaming, constant-expression folding, formatting normalization, source minification, and Lua-VM string byte escaping.
- **Hybrid WASM Runtime:** Pure Lua modules in `lua/` execute inside a sandboxed `wasmoon` WebAssembly VM via a versioned `1.0` JSON envelope—zero native `lua` binary required.
- **REST Integration API & Web Status Portal:** Express server on port `3000` exposing `/api/v1/status`, `/api/v1/presets`, `/api/v1/validate`, `/api/v1/transform`, and `/api/v1/execute`.
- **CLI Tooling:** `zerolua` CLI supporting `transform`, `validate`, `config init`, `--help`, and `--version`.

## Quick Commands

```bash
npm run dev       # Start Express API + Web Status Portal on port 3000
npm test          # Run unit, AST, hybrid WASM, and behavior-preservation tests
npm run lint      # Type-check entire workspace
npm run cli -- --help
```

## Licensing & Notices

Licensed under the MIT License (`LICENSE`), subject to third-party audits recorded in `THIRD_PARTY_NOTICES.md`.
