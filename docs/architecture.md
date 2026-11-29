# ZeroLua Hybrid Architecture Specification

## 1. Two-Layer Hybrid Design

ZeroLua separates **developer tooling and static analysis** (TypeScript) from **Lua-native runtime processing** (pure Lua executed inside an embedded WebAssembly Lua VM via `wasmoon`):

1. **TypeScript Orchestration Layer (`packages/`)**
   - `packages/core`: Configuration validation, preset resolution (`none`, `basic`, `balanced`, `custom`), plugin registry, diagnostics, and pipeline scheduling.
   - `packages/frontend`: Independent clean-room lexers and recursive-descent parsers for `lua51` and `luau`.
   - `packages/transforms`: Scope-aware AST transformations (`constant-folding`, `identifier-renaming`, `formatting`, `minify`).
   - `packages/validator`: Structural AST validation and post-transform round-trip syntax checks.
   - `packages/generator`: Deterministic source emitter supporting both Lua 5.1 and Luau syntax.
   - `packages/adapters`: Sandboxed `wasmoon` WASM VM bridge.

2. **Lua Processing Layer (`lua/`)**
   - `lua/core/envelope.lua`: Validates the versioned `1.0` request/response envelope.
   - `lua/transforms/string_escape.lua`: Byte-escapes quoted string literals while preserving comments, long brackets, and Luau interpolated strings.
   - `lua/transforms/minify.lua`: Runs Lua `load()` chunk verification inside the isolated WASM VM.
   - `lua/adapters/zerolua_bridge.lua`: Dispatches `probe`, `validate`, and `transform` requests inside the Lua VM.

## 2. Versioned Bridge Contract (Schema v1.0)

TypeScript and Lua communicate strictly through a JSON-serializable v1.0 envelope:

```json
{
  "schemaVersion": "1.0",
  "operation": "transform",
  "target": "lua51",
  "source": "local x = 1",
  "options": {
    "minify": true,
    "stringEscaping": false,
    "preserveComments": false
  }
}
```

Each invocation runs inside a fresh, sandboxed WASM VM (`os`, `io`, `debug`, `dofile`, `loadfile` stripped; `functionTimeout: 1500ms`), guaranteeing deterministic, offline execution with zero native binary dependencies.
