# Third-Party Notices and License Audit

ZeroLua is licensed under the MIT License (`LICENSE`). ZeroLua's own MIT license does not override any third-party licenses or notices. All external research references and runtime dependencies are audited below.

---

## 1. Runtime Dependencies

### Wasmoon (`wasmoon`)
- **License:** MIT License
- **Purpose:** Embedded WebAssembly Lua VM executing ZeroLua's pure-Lua processing layer offline in Node.js and browser-compatible environments without native Lua binaries.
- **Source:** https://github.com/ceifa/wasmoon

---

## 2. Research References & Compatibility Audit

The following public repositories were audited during Phase 0. Per ZeroLua policy, repositories without a compatible open-source license are strictly excluded from code copying and used solely to understand public language edge cases and testing expectations.

| Repository | Audited License | Compatibility | Integration Status |
| :--- | :--- | :--- | :--- |
| `prometheus-lua/Prometheus` | Prometheus License (Modified MIT with mandatory attribution) | Conditionally compatible (requires *"Based on Prometheus by Elias Oelschner, https://github.com/prometheus-lua/Prometheus"* notice if derived or included) | Architecture & pass design studied; clean-room implementation used in ZeroLua (no Prometheus source copied) |
| `zeusssz/hercules-obfuscator` | Apache-2.0 | Compatible with MIT when Apache notices are preserved | Pass pipeline concepts studied; clean-room implementation used in ZeroLua |
| `PY44N/LuaObfuscatorV2` | No explicit license (All Rights Reserved) | **Incompatible** for copying | Excluded from code reuse; clean-room implementation only |
| `Federal9999/Luarmor` | No explicit license (All Rights Reserved) | **Incompatible** for copying | Excluded from code reuse; clean-room implementation only |
| `VTILServer/Luraph` | Mixed (MIT client tooling; core internals not permissively licensed) | **Incompatible** for core code reuse | Excluded from code reuse; clean-room implementation only |
