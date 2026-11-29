import fs from 'fs';
import path from 'path';
import { LuaFactory, type LuaEngine } from 'wasmoon';
import type { HybridEnvelopeV1, HybridResponseV1 } from '../core/types.ts';

const LUA_ROOT = path.resolve(process.cwd(), 'lua');
const MAX_SANDBOX_LOG_LINES = 256;
const MAX_SANDBOX_LOG_CHARS = 65_536;
const MAX_CONCURRENT_EXECUTIONS = 4;

interface LoadedLuaModules {
  envelope: string;
  stringEscape: string;
  minify: string;
  bridge: string;
}

let cachedModules: LoadedLuaModules | null = null;
let sharedFactory: LuaFactory | null = null;
let activeExecutions = 0;

function loadLuaModulesFromDisk(): LoadedLuaModules {
  if (cachedModules) return cachedModules;
  cachedModules = {
    envelope: fs.readFileSync(path.join(LUA_ROOT, 'core/envelope.lua'), 'utf8'),
    stringEscape: fs.readFileSync(path.join(LUA_ROOT, 'transforms/string_escape.lua'), 'utf8'),
    minify: fs.readFileSync(path.join(LUA_ROOT, 'transforms/minify.lua'), 'utf8'),
    bridge: fs.readFileSync(path.join(LUA_ROOT, 'adapters/zerolua_bridge.lua'), 'utf8'),
  };
  return cachedModules;
}

async function getFactory(): Promise<LuaFactory> {
  if (!sharedFactory) {
    sharedFactory = new LuaFactory();
  }
  return sharedFactory;
}

async function createBaseEngine(): Promise<LuaEngine> {
  const factory = await getFactory();
  return factory.createEngine({
    openStandardLibs: true,
    injectObjects: false,
    enableProxy: false,
    functionTimeout: 1500,
  });
}

function sanitizeSandboxError(msg: string): string {
  return msg
    .replace(/\/usr\/[^\s'"]+/g, '[restricted]')
    .replace(/\/app\/[^\s'"]+/g, '[restricted]')
    .trim();
}

const SANDBOX_LOCKDOWN_LUA = `
  local _raw_load = load
  local _raw_error = error
  local _raw_pcall = pcall
  local _raw_type = type
  local _raw_pairs = pairs
  local _raw_rawget = rawget
  local _raw_getmt = getmetatable
  local _raw_setmt = setmetatable
  local _raw_tostring = tostring
  local _raw_select = select
  local _raw_clock = os and os.clock
  local _raw_sethook = debug and debug.sethook
  local _raw_byte = string and string.byte
  local _raw_rep = string and string.rep
  local _raw_dump = string and string.dump
  local _raw_concat = table and table.concat
  local _raw_co_create = coroutine and coroutine.create
  local _raw_co_resume = coroutine and coroutine.resume

  local _sandboxNative = {}

  if package then
    if _raw_type(package.loaded) == "table" then
      for k in _raw_pairs(package.loaded) do
        package.loaded[k] = nil
      end
    end
    if _raw_type(package.preload) == "table" then
      for k in _raw_pairs(package.preload) do
        package.preload[k] = nil
      end
    end
    if _raw_type(package.searchers) == "table" then
      for k in _raw_pairs(package.searchers) do
        package.searchers[k] = nil
      end
    end
    package.path = ""
    package.cpath = ""
    package.loadlib = nil
    package.searchpath = nil
  end
  package = nil

  require = function()
    _raw_error("require is disabled in ZeroLua sandbox", 2)
  end
  _sandboxNative[require] = true

  os = {
    clock = os and os.clock,
    time = os and os.time,
    date = os and os.date,
    difftime = os and os.difftime,
  }
  io = nil
  debug = nil
  dofile = nil
  loadfile = nil
  collectgarbage = nil
  warn = nil
  newproxy = nil

  setmetatable = function(t, mt)
    if _raw_type(mt) == "table" and (_raw_rawget(mt, "__gc") ~= nil or mt.__gc ~= nil) then
      _raw_error("__gc metamethod is disabled in ZeroLua sandbox", 2)
    end
    return _raw_setmt(t, mt)
  end
  _sandboxNative[setmetatable] = true

  if string then
    if _raw_dump then
      string.dump = function(fn, strip)
        if _sandboxNative[fn] then
          _raw_error("unable to dump given function", 2)
        end
        local ok = _raw_pcall(_raw_dump, fn, strip)
        if not ok then
          _raw_error("unable to dump given function", 2)
        end
        return ""
      end
      _sandboxNative[string.dump] = true
    end
    if _raw_rep then
      string.rep = function(s, n, sep)
        if _raw_type(s) ~= "string" then
          s = _raw_tostring(s)
        end
        local count = tonumber(n) or 0
        if count > 1048576 or (#s * count) > 2097152 then
          _raw_error("string.rep allocation limit exceeded in ZeroLua sandbox", 2)
        end
        return _raw_rep(s, count, sep)
      end
      _sandboxNative[string.rep] = true
    end
  end

  local function _safe_load(chunk, chunkname, _mode, env)
    if _raw_type(chunk) ~= "string" then
      return nil, "only string chunks are permitted in ZeroLua sandbox"
    end
    if _raw_byte and _raw_byte(chunk, 1) == 27 then
      return nil, "binary bytecode loading is disabled in ZeroLua sandbox"
    end
    local safeEnv = (_raw_type(env) == "table") and env or _G
    return _raw_load(chunk, chunkname or "=(sandbox)", "t", safeEnv)
  end
  _sandboxNative[_safe_load] = true
  load = _safe_load
  loadstring = _safe_load

  local function _freezeLib(tbl, libName)
    if _raw_type(tbl) ~= "table" then
      return tbl
    end
    local copy = {}
    for k, v in _raw_pairs(tbl) do
      copy[k] = v
    end
    return _raw_setmt({}, {
      __index = copy,
      __newindex = function()
        _raw_error("cannot modify read-only library '" .. libName .. "' in ZeroLua sandbox", 2)
      end,
      __pairs = function()
        return _raw_pairs(copy)
      end,
      __metatable = false,
    })
  end
`;

const FREEZE_SHARED_LIBS_LUA = `
  math = _freezeLib(math, "math")
  table = _freezeLib(table, "table")
  string = _freezeLib(string, "string")
  coroutine = _freezeLib(coroutine, "coroutine")
  utf8 = _freezeLib(utf8, "utf8")
  os = _freezeLib(os, "os")

  local _strMt = _raw_getmt("")
  if _raw_type(_strMt) == "table" then
    _strMt.__index = string
    _strMt.__metatable = false
  end
`;

export async function runHybridLuaBridge(envelope: HybridEnvelopeV1): Promise<HybridResponseV1> {
  const started = performance.now();
  const engine = await createBaseEngine();

  try {
    const modules = loadLuaModulesFromDisk();
    engine.global.set('__ZL_MOD_ENVELOPE', modules.envelope);
    engine.global.set('__ZL_MOD_STRING_ESCAPE', modules.stringEscape);
    engine.global.set('__ZL_MOD_MINIFY', modules.minify);
    engine.global.set('__ZL_MOD_BRIDGE', modules.bridge);
    engine.global.set('__ZL_REQUEST', envelope);

    const handleBridge = (await engine.doString(`
      package.preload["core.envelope"] = function()
        return assert(load(__ZL_MOD_ENVELOPE, "core.envelope", "t"))()
      end
      package.preload["transforms.string_escape"] = function()
        return assert(load(__ZL_MOD_STRING_ESCAPE, "transforms.string_escape", "t"))()
      end
      package.preload["transforms.minify"] = function()
        return assert(load(__ZL_MOD_MINIFY, "transforms.minify", "t"))()
      end
      package.preload["adapters.zerolua_bridge"] = function()
        return assert(load(__ZL_MOD_BRIDGE, "adapters.zerolua_bridge", "t"))()
      end

      local bridge = require("adapters.zerolua_bridge")
      local req = __ZL_REQUEST
      __ZL_MOD_ENVELOPE = nil
      __ZL_MOD_STRING_ESCAPE = nil
      __ZL_MOD_MINIFY = nil
      __ZL_MOD_BRIDGE = nil
      __ZL_REQUEST = nil

      ${SANDBOX_LOCKDOWN_LUA}
      ${FREEZE_SHARED_LIBS_LUA}

      return function()
        return bridge.handle(req)
      end
    `)) as () => Promise<HybridResponseV1 | undefined>;

    const rawRes = await handleBridge();
    const durationMs = Math.round((performance.now() - started) * 100) / 100;

    if (!rawRes || typeof rawRes !== 'object') {
      return {
        schemaVersion: '1.0',
        ok: false,
        diagnostics: [
          {
            severity: 'error',
            code: 'ZL_WASM_NO_RESPONSE',
            message: 'Embedded Lua VM did not return a valid v1.0 response envelope.',
            line: 1,
            column: 1,
          },
        ],
        durationMs,
      };
    }

    return {
      ...rawRes,
      diagnostics: Array.isArray(rawRes.diagnostics) ? rawRes.diagnostics : [],
      durationMs,
    };
  } finally {
    engine.global.close();
  }
}

export async function probeWasmLuaVm(): Promise<{
  ready: boolean;
  runtime: string;
  luaVersion: string;
  error?: string;
}> {
  try {
    const res = await runHybridLuaBridge({
      schemaVersion: '1.0',
      operation: 'probe',
      target: 'lua51',
      source: 'return true',
      options: {
        minify: false,
        stringEscaping: false,
        preserveComments: true,
      },
    });
    return {
      ready: res.ok,
      runtime: 'wasmoon (WASM)',
      luaVersion: res.luaVersion ?? 'Lua WASM',
    };
  } catch (err) {
    return {
      ready: false,
      runtime: 'wasmoon (WASM)',
      luaVersion: 'unavailable',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface SandboxExecutionResult {
  ok: boolean;
  logs: string[];
  returnValue: unknown;
  error?: string;
  durationMs: number;
}

/**
 * Executes Lua 5.1 source in a locked-down WASM VM capturing `print(...)`
 * output. Enforces module/package stripping, text-only chunk loading,
 * coroutine/loop instruction deadlines, and bounded output capture.
 */
export async function executeLua51Sandbox(source: string): Promise<SandboxExecutionResult> {
  const started = performance.now();
  if (activeExecutions >= MAX_CONCURRENT_EXECUTIONS) {
    return {
      ok: false,
      logs: [],
      returnValue: null,
      error: 'Sandbox execution capacity reached. Please retry shortly.',
      durationMs: 0,
    };
  }

  activeExecutions += 1;
  const engine = await createBaseEngine();
  const logs: string[] = [];
  let totalLogChars = 0;

  try {
    engine.global.set('__zl_print', (line: string) => {
      if (logs.length >= MAX_SANDBOX_LOG_LINES || totalLogChars >= MAX_SANDBOX_LOG_CHARS) {
        throw new Error('ZeroLua sandbox output limit exceeded.');
      }
      const text = String(line).slice(0, MAX_SANDBOX_LOG_CHARS - totalLogChars);
      totalLogChars += text.length;
      logs.push(text);
    });

    const runSandboxedChunk = (await engine.doString(`
      local _zl_emit = __zl_print
      __zl_print = nil

      ${SANDBOX_LOCKDOWN_LUA}

      local _printedLines = 0
      print = function(...)
        _printedLines = _printedLines + 1
        if _printedLines > ${MAX_SANDBOX_LOG_LINES} then
          _raw_error("ZeroLua sandbox print limit exceeded", 2)
        end
        local parts = {}
        local n = _raw_select("#", ...)
        for i = 1, n do
          parts[i] = _raw_tostring(_raw_select(i, ...))
        end
        _zl_emit(_raw_concat(parts, "\\t"))
      end

      local _activeWatchdog = nil
      if _raw_co_create and _raw_sethook then
        coroutine.create = function(fn)
          local co = _raw_co_create(fn)
          if _activeWatchdog then
            _raw_sethook(co, _activeWatchdog, "", 10000)
          end
          return co
        end
        coroutine.wrap = function(fn)
          local co = coroutine.create(fn)
          return function(...)
            local ok, res = _raw_co_resume(co, ...)
            if not ok then
              _raw_error(res, 2)
            end
            return res
          end
        end
        _sandboxNative[coroutine.create] = true
        _sandboxNative[coroutine.wrap] = true
      end

      ${FREEZE_SHARED_LIBS_LUA}

      return function(src)
        local deadline = (_raw_clock and _raw_clock() or 0) + 1.4
        local ticks = 0
        _activeWatchdog = function()
          ticks = ticks + 1
          if ticks > 25000 or (_raw_clock and _raw_clock() > deadline) then
            _raw_error("ZeroLua sandbox execution quota exceeded", 0)
          end
        end
        local fn, err = _safe_load(src, "=(sandbox)", "t", _G)
        if not fn then
          _raw_error(err, 0)
        end
        return fn()
      end
    `)) as (src: string) => Promise<unknown>;

    const returnValue = await runSandboxedChunk(source);
    return {
      ok: true,
      logs,
      returnValue: returnValue ?? null,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      logs,
      returnValue: null,
      error: sanitizeSandboxError(rawMsg),
      durationMs: Math.round((performance.now() - started) * 100) / 100,
    };
  } finally {
    activeExecutions = Math.max(0, activeExecutions - 1);
    engine.global.close();
  }
}
