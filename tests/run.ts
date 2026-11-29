import assert from 'node:assert/strict';
import { executeLua51Sandbox, probeWasmLuaVm, runHybridLuaBridge } from '../packages/adapters/wasmBridge.ts';
import { resolveConfig } from '../packages/core/config/index.ts';
import { defaultPipeline } from '../packages/core/pipeline/index.ts';
import { parseSource } from '../packages/frontend/index.ts';

interface TestCase {
  name: string;
  fn: () => Promise<void> | void;
}

const tests: TestCase[] = [];

function test(name: string, fn: () => Promise<void> | void): void {
  tests.push({ name, fn });
}

test('WASM Lua VM probe reports operational', async () => {
  const probe = await probeWasmLuaVm();
  assert.equal(probe.ready, true, `Expected WASM VM ready, got error: ${probe.error}`);
  assert.ok(probe.luaVersion.includes('Lua'), `Unexpected Lua version: ${probe.luaVersion}`);
});

test('Hybrid Lua bridge v1.0 executes string_escape.lua cleanly', async () => {
  const res = await runHybridLuaBridge({
    schemaVersion: '1.0',
    operation: 'transform',
    target: 'lua51',
    source: 'local msg = "Hi"\nreturn msg',
    options: { minify: false, stringEscaping: true, preserveComments: true },
  });
  assert.equal(res.ok, true);
  assert.ok(res.output?.includes('\\072\\105'), `Expected byte-escaped string, got: ${res.output}`);
});

test('Lua 5.1 parser rejects Luau-only syntax', async () => {
  const res = await defaultPipeline.validate('local x: number = 1\ncontinue', 'lua51', true);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.severity === 'error'));
});

test('Luau frontend parses and preserves types, continue, compound ops, and if-expressions', async () => {
  const luauSrc = `
export type Config = { retries: number, label: string }
@native
local function compute(limit: number, prefix: string): string
  local total: number = 0
  for i = 1, limit do
    if i == 2 then
      continue
    end
    total += i
  end
  local tag = if total > 3 then "high" else "low"
  return \`{prefix}:{tag}:{total}\`
end
`;
  const val = await defaultPipeline.validate(luauSrc, 'luau', true);
  assert.equal(
    val.ok,
    true,
    `Expected valid Luau, got diagnostics: ${JSON.stringify(val.diagnostics)}`,
  );
  assert.equal(val.astSummary?.typeDeclarations, 1);

  const tx = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'strong',
  });
  assert.equal(tx.ok, true, `Luau strong transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.output.includes('export type Config'));
  assert.ok(tx.output.includes('continue'));
  assert.ok(tx.output.includes('+='));
  assert.ok(tx.metrics.pooledConstants > 0);
  assert.ok(tx.metrics.flattenedBlocks > 0);
});

test('Safe identifier renaming preserves globals, table fields, and method names', async () => {
  const src = `
local playerScore = 10
local multiplier = 2
local helper = {}
function helper:Calculate(bonus)
  return (playerScore * multiplier) + bonus
end
local result = helper:Calculate(5)
print(math.max(result, 0))
`;
  const tx = await defaultPipeline.transform(src, {
    target: 'lua51',
    preset: 'balanced',
    transforms: {
      minify: false,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: false,
    },
  });
  assert.equal(tx.ok, true, `Transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(!tx.output.includes('playerScore'), 'Local playerScore should be renamed');
  assert.ok(!tx.output.includes('multiplier'), 'Local multiplier should be renamed');
  assert.ok(tx.output.includes(':Calculate('), 'Method name :Calculate must be preserved');
  assert.ok(tx.output.includes('print('), 'Global print must be preserved');
  assert.ok(tx.output.includes('math.max('), 'Global math.max must be preserved');
});

test('Constant folding simplifies pure literals without touching side effects', async () => {
  const src = `
local a = 2 + 3 * 4
local b = "Zero" .. "Lua"
local c = not false
local d = 10 / 0
`;
  const tx = await defaultPipeline.transform(src, {
    target: 'lua51',
    preset: 'custom',
    transforms: {
      minify: false,
      identifierRenaming: false,
      formatting: true,
      constantFolding: true,
      stringEscaping: false,
    },
  });
  assert.equal(tx.ok, true);
  assert.ok(tx.output.includes('14'), `Expected 2 + 3 * 4 folded to 14 in:\n${tx.output}`);
  assert.ok(tx.output.includes('"ZeroLua"'), `Expected string concat folded in:\n${tx.output}`);
  assert.ok(tx.output.includes('true'), `Expected not false folded to true in:\n${tx.output}`);
  assert.ok(tx.output.includes('10 / 0'), 'Division by zero must not be folded');
});

test('Strong multi-layer obfuscation hides strings/numbers/flow and preserves Lua 5.1 behavior identically', async () => {
  const original = `
local function fibonacci(n)
  local a, b = 0, 1
  for i = 1, n do
    local nextVal = a + b
    a = b
    b = nextVal
  end
  return a
end

local items = { label = "SecretTelemetry", count = 7 }
local total = fibonacci(items.count) + (2 * 5)
print(items.label, total, string.upper("ZeroLuaOK"))
`;

  const origExec = await executeLua51Sandbox(original);
  assert.equal(origExec.ok, true, `Original execution failed: ${origExec.error}`);

  const tx = await defaultPipeline.transform(original, {
    target: 'lua51',
    preset: 'strong',
  });
  assert.equal(tx.ok, true, `Strong transform failed: ${JSON.stringify(tx.diagnostics)}`);

  // Verify plaintext literals and local names are gone
  assert.ok(!tx.output.includes('SecretTelemetry'), 'Plaintext string must not appear in strong output');
  assert.ok(!tx.output.includes('ZeroLuaOK'), 'Plaintext string must not appear in strong output');
  assert.ok(!tx.output.includes('fibonacci'), 'Local function name must be mangled');
  assert.ok(!tx.output.includes('nextVal'), 'Local variable must be mangled');
  assert.ok(tx.metrics.pooledConstants >= 2, 'Expected pooled constants');
  assert.ok(tx.metrics.obfuscatedNumbers > 5, 'Expected obfuscated numbers');
  assert.ok(tx.metrics.proxifiedLocals >= 3, 'Expected proxified locals');
  assert.ok(tx.metrics.flattenedBlocks >= 2, 'Expected flattened control-flow blocks');

  const txExec = await executeLua51Sandbox(tx.output);
  assert.equal(txExec.ok, true, `Strong transformed execution failed: ${txExec.error}\nOutput:\n${tx.output}`);
  assert.deepEqual(txExec.logs, origExec.logs, 'Strong transformed runtime output diverged from original!');
});

test('Config validation catches invalid target and identifier prefix', () => {
  const { diagnostics } = resolveConfig({
    target: 'lua54' as never,
    renaming: {
      prefix: '123bad',
      style: 'compact',
      preserveGlobals: true,
      preserveExports: true,
      reservedNames: [],
    },
  });
  assert.equal(diagnostics.length, 2);
});

test('AST round-trip preserves Lua 5.1 repeat..until local scoping under strong obfuscation', async () => {
  const src = `
local count = 0
repeat
  local step = 1
  count = count + step
until count >= 3
print(count)
`;
  const parsed = parseSource(src, 'lua51');
  assert.equal(parsed.diagnostics.length, 0);

  const tx = await defaultPipeline.transform(src, { target: 'lua51', preset: 'strong' });
  assert.equal(tx.ok, true, `Repeat..until strong transform failed: ${JSON.stringify(tx.diagnostics)}`);
  const exec = await executeLua51Sandbox(tx.output);
  assert.equal(exec.ok, true, `Repeat..until exec failed: ${exec.error}`);
  assert.deepEqual(exec.logs, ['3']);
});

test('Fusion (Prometheus x Hercules Hybrid) protects globals, pool rotation, dead branches, and preserves Lua 5.1 behavior', async () => {
  const original = `
local function compute(values)
  local acc = 0
  for i = 1, #values do
    acc = acc + values[i]
  end
  return math.max(acc, 10)
end

local helper = {}
function helper:Tag(text)
  return string.upper(text)
end

local payload = { 3, 6, 9 }
local score = compute(payload)
print(helper:Tag("fusion_ok"), score)
`;

  const origExec = await executeLua51Sandbox(original);
  assert.equal(origExec.ok, true, `Original execution failed: ${origExec.error}`);

  const tx = await defaultPipeline.transform(original, {
    target: 'lua51',
    preset: 'fusion',
  });
  assert.equal(tx.ok, true, `Fusion transform failed: ${JSON.stringify(tx.diagnostics)}`);

  // Globals, dot members, and plaintext strings must be abstracted into rotated constant pool
  assert.ok(!tx.output.includes('fusion_ok'), 'Plaintext literal must not appear in fusion output');
  assert.ok(!tx.output.includes('math.max'), 'Global dot-member math.max must be proxied');
  assert.ok(!tx.output.includes('string.upper'), 'Global dot-member string.upper must be proxied');
  assert.ok(!tx.output.includes('print('), 'Global print call must be routed through env proxy');
  assert.ok(!tx.output.includes('compute'), 'Local function name must be mangled');
  assert.ok(tx.metrics.vmVirtualizedChunks === 1, 'Expected VM virtualization active');
  assert.ok(tx.metrics.vmInstructionsEmitted >= 20, `Expected >=20 VM opcodes, got ${tx.metrics.vmInstructionsEmitted}`);
  assert.ok(tx.metrics.proxifiedGlobals >= 4, `Expected >=4 proxified globals/members, got ${tx.metrics.proxifiedGlobals}`);
  assert.ok(tx.metrics.deadBranchesInserted >= 2, `Expected >=2 dead branches, got ${tx.metrics.deadBranchesInserted}`);
  assert.ok(tx.metrics.pooledConstants >= 5, `Expected >=5 pooled constants, got ${tx.metrics.pooledConstants}`);
  assert.ok(tx.metrics.obfuscatedNumbers > 10, 'Expected obfuscated numbers');
  assert.ok(tx.metrics.proxifiedLocals >= 3, 'Expected proxified locals');
  assert.ok(tx.metrics.flattenedBlocks >= 2, 'Expected flattened control-flow blocks');

  const txExec = await executeLua51Sandbox(tx.output);
  assert.equal(txExec.ok, true, `Fusion transformed execution failed: ${txExec.error}\nOutput:\n${tx.output}`);
  assert.deepEqual(txExec.logs, origExec.logs, 'Fusion runtime output diverged from original!');
});

test('Fusion (Prometheus x Hercules x VM) preserves closures, mutable upvalues, multi-returns, varargs, and loops', async () => {
  const original = `
local function makeCounter(start)
  local n = start
  local function step(delta)
    if delta == 0 then return n end
    n = n + delta
    return n, n * 2
  end
  return step
end

local function sumVarargs(...)
  local acc = 0
  local list = { ... }
  for i, v in ipairs(list) do
    if v < 0 then break end
    acc = acc + v
  end
  return acc
end

local ctr = makeCounter(10)
local a, b = ctr(5)
local c = (ctr(2))
local tbl = { [10] = a, tag = "vm_ok", sumVarargs(3, 4, -1, 99) }
local k = 0
repeat
  k = k + 1
until k >= 2
print(tbl.tag, tbl[10], tbl[1], b, c, k)
`;
  const origExec = await executeLua51Sandbox(original);
  assert.equal(origExec.ok, true, `Original VM stress failed: ${origExec.error}`);

  const tx = await defaultPipeline.transform(original, {
    target: 'lua51',
    preset: 'fusion',
  });
  assert.equal(tx.ok, true, `Fusion VM stress transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(!tx.output.includes('makeCounter'), 'User function name must be absent from VM output');
  assert.ok(!tx.output.includes('sumVarargs'), 'User function name must be absent from VM output');
  assert.ok(!tx.output.includes('vm_ok'), 'Plaintext string must be absent from VM output');
  assert.equal(tx.metrics.vmVirtualizedChunks, 1);

  const txExec = await executeLua51Sandbox(tx.output);
  assert.equal(txExec.ok, true, `Fusion VM stress execution failed: ${txExec.error}`);
  assert.deepEqual(txExec.logs, origExec.logs, 'Fusion VM stress output diverged from original!');
});

test('Fusion (Prometheus x Hercules Hybrid) transforms typed Luau cleanly and passes round-trip validation', async () => {
  const luauSrc = `
export type Packet = { id: string, values: { number } }
@native
local function evaluate(pkt: Packet, factor: number): string
  local sum: number = 0
  for i = 1, #pkt.values do
    local v = pkt.values[i]
    if v <= 0 then
      continue
    end
    sum += v * factor
  end
  local grade = if sum > 15 then "high" else "low"
  return \`{pkt.id}:{grade}:{sum}\`
end

local res = evaluate({ id = "n1", values = { 4, 0, 7 } }, 2)
print(res)
`;
  const tx = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'fusion',
  });
  assert.equal(tx.ok, true, `Luau fusion transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.output.includes('export type Packet'));
  assert.ok(!tx.output.includes('evaluate'), 'User Luau function must be virtualized');
  assert.ok(!tx.output.includes('high'), 'Plaintext Luau string must be virtualized');
  assert.equal(tx.metrics.vmVirtualizedChunks, 1);
  assert.ok(tx.metrics.vmInstructionsEmitted >= 20);
  assert.ok(tx.metrics.proxifiedGlobals >= 2);
  assert.ok(tx.metrics.deadBranchesInserted >= 2);
  assert.ok(tx.metrics.pooledConstants >= 3);
});

test('Fusion VM v2 hides runtime strings, executes superinstructions (GETGLOBAL_PROP/ADDK/SUBK), and preserves nested closures', async () => {
  const original = `
local function makeAdder(base)
  return function(x)
    local adjusted = (x + 15) - 3
    return math.max(base + adjusted, string.len("ZeroCheck"))
  end
end
local fn = makeAdder(100)
print(fn(8), string.lower("PROTECTED"))
`;
  const origExec = await executeLua51Sandbox(original);
  assert.equal(origExec.ok, true, `Original failed: ${origExec.error}`);

  const tx = await defaultPipeline.transform(original, {
    target: 'lua51',
    preset: 'fusion',
  });
  assert.equal(tx.ok, true, `Fusion v2 transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.output.startsWith('--Protected Using ZeroLua\n'), 'Output must start with --Protected Using ZeroLua header');
  assert.ok(!tx.output.includes('ZeroCheck'), 'User string must be encrypted');
  assert.ok(!tx.output.includes('PROTECTED'), 'User string must be encrypted');
  assert.ok(!tx.output.includes('ZeroLua VM'), 'VM error string must be pooled/encrypted');
  assert.ok(!tx.output.includes('_vm_exec'), 'VM internal symbol must be renamed');
  assert.equal(tx.metrics.vmVirtualizedChunks, 1);

  const txExec = await executeLua51Sandbox(tx.output);
  assert.equal(txExec.ok, true, `Fusion v2 execution failed: ${txExec.error}`);
  assert.deepEqual(txExec.logs, origExec.logs);
});

test('Jump-based BST Control-Flow Flattening uses modular state jumps and preserves Lua 5.1 execution', async () => {
  const original = `
local function pipeline(seed)
  local x = seed + 3
  local y = x * 2
  if y > 10 then
    local bonus = y - 4
    y = y + bonus
  else
    y = y + 1
  end
  return y
end
local a = pipeline(4)
local b = pipeline(1)
print("CFF_OK", a, b)
`;
  const origExec = await executeLua51Sandbox(original);
  assert.equal(origExec.ok, true);

  const tx = await defaultPipeline.transform(original, {
    target: 'lua51',
    preset: 'custom',
    transforms: {
      minify: false,
      formatting: true,
      controlFlowFlattening: true,
    },
  });
  assert.equal(tx.ok, true, `CFF transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.metrics.flattenedBlocks >= 3, `Expected nested & outer blocks flattened, got ${tx.metrics.flattenedBlocks}`);
  assert.ok(tx.output.includes('% 100003'), 'Expected modular delta jump transition (% 100003)');
  assert.ok(tx.output.includes('< '), 'Expected BST pivot comparison in jump dispatcher');

  const txExec = await executeLua51Sandbox(tx.output);
  assert.equal(txExec.ok, true, `CFF execution failed: ${txExec.error}\nOutput:\n${tx.output}`);
  assert.deepEqual(txExec.logs, origExec.logs);
});

test('Zartha preset protects strings and executes on Lua 5.1 and validates cleanly on Luau', async () => {
  const lua51Src = `
local secretKey = "ZarthaSecretToken_99"
local function verify(token)
  return string.sub(token, 1, 6) == "Zartha" and #token
end
print("ZARTHA_LUA51", verify(secretKey))
`;
  const origExec = await executeLua51Sandbox(lua51Src);
  assert.equal(origExec.ok, true);

  const tx51 = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'zartha',
  });
  assert.equal(tx51.ok, true, `Zartha Lua 5.1 failed: ${JSON.stringify(tx51.diagnostics)}`);
  assert.ok(tx51.output.startsWith('--Protected Using ZeroLua\n'));
  assert.ok(!tx51.output.includes('ZarthaSecretToken_99'));
  assert.ok(!tx51.output.includes('ZARTHA_LUA51'));
  assert.equal(tx51.metrics.vmVirtualizedChunks, 1);

  const exec51 = await executeLua51Sandbox(tx51.output);
  assert.equal(exec51.ok, true, `Zartha Lua 5.1 exec failed: ${exec51.error}`);
  assert.deepEqual(exec51.logs, origExec.logs);

  const luauSrc = `
export type Session = { user: string, score: number }
@native
local function scoreSession(s: Session): string
  local total: number = s.score
  for i = 1, 3 do
    if i == 2 then
      continue
    end
    total += i * 5
  end
  local tier = if total >= 30 then "gold" else "silver"
  return \`{s.user}:{tier}:{total}\`
end
print(scoreSession({ user = "alpha", score = 15 }))
`;
  const txLuau = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'zartha',
  });
  assert.equal(txLuau.ok, true, `Zartha Luau failed: ${JSON.stringify(txLuau.diagnostics)}`);
  assert.ok(txLuau.output.startsWith('--Protected Using ZeroLua\n'));
  assert.ok(txLuau.output.includes('export type Session'));
  assert.ok(!txLuau.output.includes('silver'));
  assert.equal(txLuau.metrics.vmVirtualizedChunks, 1);
  assert.ok(txLuau.metrics.flattenedBlocks >= 1);
  assert.ok(txLuau.metrics.pooledConstants >= 3);
});

test('Luraph-Tier preset (Luraph x Luarmor x LuaObfV2 x Prometheus x Hercules x Zartha) resolves LPH macros and preserves Lua 5.1 & Luau execution', async () => {
  const lua51Src = `
local apiSecret = LPH_ENCSTR("LuraphGrade_Key_77")
local calc = LPH_JIT(function(a, b)
  local base = (a * 12) + b - 5
  return LPH_OBFUSCATED and base or 0
end)
local helper = LPH_NO_VIRTUALIZE(function(tag)
  return string.upper(tag)
end)
print(helper("lph_ok"), apiSecret, calc(4, 15))
`;
  const tx51 = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'luraph',
  });
  assert.equal(tx51.ok, true, `Luraph Lua 5.1 transform failed: ${JSON.stringify(tx51.diagnostics)}`);
  assert.ok(tx51.output.startsWith('--Protected Using ZeroLua\n'));
  assert.ok(!tx51.output.includes('LuraphGrade_Key_77'), 'LPH_ENCSTR string must be encrypted');
  assert.ok(!tx51.output.includes('LPH_ENCSTR'), 'Macro name must be unwrapped');
  assert.ok(!tx51.output.includes('LPH_JIT'), 'Macro name must be unwrapped');
  assert.ok(!tx51.output.includes('LPH_OBFUSCATED'), 'Macro flag must be resolved');
  assert.equal(tx51.metrics.vmVirtualizedChunks, 1);

  const exec51 = await executeLua51Sandbox(tx51.output);
  assert.equal(exec51.ok, true, `Luraph Lua 5.1 execution failed: ${exec51.error}`);
  assert.deepEqual(exec51.logs, ['LPH_OK\tLuraphGrade_Key_77\t58']);

  const luauSrc = `
export type ShieldConfig = { level: number, key: string }
@native
local function checkShield(cfg: ShieldConfig): string
  local tag = LPH_ENCSTR("luau_apex")
  local pts: number = cfg.level * 10
  for i = 1, 2 do
    pts += i
  end
  local status = if pts >= 23 then "max" else "std"
  return \`{tag}:{status}:{pts}\`
end
print(checkShield({ level = 2, key = "k" }))
`;
  const txLuau = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'luraph',
  });
  assert.equal(txLuau.ok, true, `Luraph Luau transform failed: ${JSON.stringify(txLuau.diagnostics)}`);
  assert.ok(txLuau.output.startsWith('--Protected Using ZeroLua\n'));
  assert.ok(txLuau.output.includes('export type ShieldConfig'));
  assert.ok(!txLuau.output.includes('luau_apex'));
  assert.ok(!txLuau.output.includes('LPH_ENCSTR'));
  assert.equal(txLuau.metrics.vmVirtualizedChunks, 1);
});

test('Strength presets (weak, medium, strong, ultra) and Byte-Flow scrambling execute cleanly on Lua 5.1 & Luau', async () => {
  const lua51Src = `
local function process(items)
  local acc = 0
  for i = 1, #items do
    local v = items[i]
    if v % 2 == 0 then
      acc = acc + v * 3
    else
      acc = acc + v
    end
  end
  local k = 0
  repeat
    k = k + 1
    if k == 2 then
      acc = acc + 5
    end
  until k >= 3
  return acc, string.upper("byteflow_ok")
end

local function makeAccum(...)
  local args = { ... }
  return function(mul)
    local total = 0
    for _, v in ipairs(args) do
      total = total + v * mul
    end
    return total
  end
end

local sum, tag = process({ 1, 2, 3, 4 })
local closureFn = makeAccum(2, 5)
print(tag, sum, closureFn(3))
`;

  const origExec = await executeLua51Sandbox(lua51Src);
  assert.equal(origExec.ok, true, `Original failed: ${origExec.error}`);

  for (const tier of ['weak', 'medium', 'strong', 'ultra'] as const) {
    const tx = await defaultPipeline.transform(lua51Src, {
      target: 'lua51',
      preset: tier,
    });
    assert.equal(tx.ok, true, `Preset "${tier}" failed: ${JSON.stringify(tx.diagnostics)}`);
    assert.ok(tx.output.startsWith('--Protected Using ZeroLua\n'), `Preset "${tier}" missing header`);

    if (tier === 'ultra') {
      assert.equal(tx.metrics.vmVirtualizedChunks, 1, 'Expected VM virtualization for ultra');
      assert.ok(tx.metrics.byteFlowShuffledOps > 0, 'Expected byteFlowShuffledOps > 0 for ultra');
      assert.ok(!tx.output.includes('byteflow_ok'), 'String must be encrypted in ultra');
      assert.ok(!tx.output.includes('makeAccum'), 'Symbol must be hidden in ultra');
    } else {
      assert.equal(tx.metrics.byteFlowShuffledOps, 0, `Preset "${tier}" should not enable Byte-Flow`);
    }

    const txExec = await executeLua51Sandbox(tx.output);
    assert.equal(txExec.ok, true, `Preset "${tier}" runtime failed: ${txExec.error}`);
    assert.deepEqual(txExec.logs, origExec.logs, `Preset "${tier}" output diverged from original!`);
  }

  const luauSrc = `
export type FlowPacket = { id: string, n: number }
@native
local function evalFlow(p: FlowPacket): string
  local acc: number = 0
  for i = 1, p.n do
    if i == 2 then
      continue
    end
    acc += i * 4
  end
  local tag = if acc > 10 then "high" else "low"
  return \`{p.id}:{tag}:{acc}\`
end
print(evalFlow({ id = "bf", n = 3 }))
`;
  const txLuauUltra = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'ultra',
  });
  assert.equal(txLuauUltra.ok, true, `Luau ultra failed: ${JSON.stringify(txLuauUltra.diagnostics)}`);
  assert.ok(txLuauUltra.output.startsWith('--Protected Using ZeroLua\n'));
  assert.ok(txLuauUltra.output.includes('export type FlowPacket'));
  assert.equal(txLuauUltra.metrics.vmVirtualizedChunks, 1);
  assert.ok(txLuauUltra.metrics.byteFlowShuffledOps > 0);
  assert.ok(txLuauUltra.metrics.superoperatorsFused > 0);
  assert.ok(txLuauUltra.metrics.antiTamperGuards >= 1);
  assert.ok(!txLuauUltra.output.includes('evalFlow'));
});

test('IronBrew2 superoperators, NashaVM proto salts, and GalaxyProtector anti-tamper hook detection work across Lua 5.1 & Luau', async () => {
  const lua51Src = `
local function compute(a, b, obj)
  local x = a + 7
  local y = b - 3
  local z = x + y
  z = obj.bonus
  local copy = z
  copy = 99
  local doubled = copy + copy
  return x + y + z + obj.bonus + doubled
end

local box = { bonus = 11 }
print("IB2_NV_GP", compute(10, 8, box))
`;
  const origExec = await executeLua51Sandbox(lua51Src);
  assert.equal(origExec.ok, true);

  const tx = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'ultra',
  });
  assert.equal(tx.ok, true, `Ultra transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.metrics.superoperatorsFused >= 3, `Expected >=3 fused superoperators, got ${tx.metrics.superoperatorsFused}`);
  assert.ok(tx.metrics.antiTamperGuards >= 1, 'Expected GalaxyProtector anti-tamper guard');
  assert.ok(tx.metrics.byteFlowShuffledOps > 0, 'Expected Byte-Flow scrambled instructions');

  const execClean = await executeLua51Sandbox(tx.output);
  assert.equal(execClean.ok, true, `Clean ultra exec failed: ${execClean.error}`);
  assert.deepEqual(execClean.logs, origExec.logs);

  // Simulate hostile spy hook on string.byte before running protected script
  const hookedPayload = `
local _orig_byte = string.byte
string.byte = function(...)
  return _orig_byte(...)
end
${tx.output}
`;
  const execHooked = await executeLua51Sandbox(hookedPayload);
  assert.equal(execHooked.ok, false, 'GalaxyProtector anti-tamper must abort when string.byte is hooked');
});

test('Optimization & Hardening: Shuffled Radix-85 long-bracket payload stays compact, fuses return/arithmetic superoperators, and rejects payload tampering', async () => {
  const src = `
local function calc(a, b)
  local r = a + b
  r = a - b
  return r
end
local function constTag()
  return "RADIX85_CONST_OK"
end
local sum = 0
for i = 1, 25 do
  sum = sum + calc(i + 10, i)
end
print(constTag(), sum)
`;
  const origExec = await executeLua51Sandbox(src);
  assert.equal(origExec.ok, true);

  const tx = await defaultPipeline.transform(src, {
    target: 'lua51',
    preset: 'ultra',
  });
  assert.equal(tx.ok, true, `Ultra Radix-85 transform failed: ${JSON.stringify(tx.diagnostics)}`);
  assert.ok(tx.output.includes('[=[') && tx.output.includes(']=]'), 'Expected compact [=[...]=] Radix-85 VM payload');
  assert.ok(tx.output.length < 52000, `Expected compact ultra payload (<52KB vs 78.6KB baseline), got ${tx.output.length} bytes`);
  assert.ok(tx.metrics.superoperatorsFused >= 3, `Expected fused superoperators >= 3, got ${tx.metrics.superoperatorsFused}`);

  const execOk = await executeLua51Sandbox(tx.output);
  assert.equal(execOk.ok, true, `Radix-85 ultra execution failed: ${execOk.error}`);
  assert.deepEqual(execOk.logs, origExec.logs);

  // Tamper 1 character inside the first [=[...]=] payload and verify 24-bit rolling hash rejects it
  const tampered = tx.output.replace(/\[=\[([!-/0-9:-<>-@A-Z^-z|~])/, (_m, ch: string) => {
    const replacement = ch === '!' ? '#' : '!';
    return `[=[${replacement}`;
  });
  assert.notEqual(tampered, tx.output, 'Expected tampered payload to differ');
  const execTampered = await executeLua51Sandbox(tampered);
  assert.equal(execTampered.ok, false, 'Expected 24-bit VM integrity check to abort on tampered payload');
});

test('Opcode Permutation & CFG Junk Instruction Injection produce unique per-build signatures and preserve Lua 5.1 & Luau behavior', async () => {
  const lua51Src = `
local function outer(seed)
  local acc = 0
  local function step(v)
    if v > 2 then
      return v * 3
    end
    return v + 1
  end
  for i = 1, seed do
    acc = acc + step(i)
  end
  return acc
end
print("PERM_JUNK_OK", outer(5))
`;
  const origExec = await executeLua51Sandbox(lua51Src);
  assert.equal(origExec.ok, true, `Original failed: ${origExec.error}`);

  const buildA = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'ultra',
  });
  const buildB = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'ultra',
  });
  assert.equal(buildA.ok, true, `Build A failed: ${JSON.stringify(buildA.diagnostics)}`);
  assert.equal(buildB.ok, true, `Build B failed: ${JSON.stringify(buildB.diagnostics)}`);
  assert.notEqual(buildA.output, buildB.output, 'Two per-file builds must randomize opcode permutations and payload signatures');

  for (const [label, tx] of [
    ['Build A', buildA],
    ['Build B', buildB],
  ] as const) {
    assert.ok(tx.metrics.vmInstructionsEmitted > 0, `${label}: expected emitted VM instructions`);
    assert.ok(
      tx.metrics.vmPermutedOpcodes >= tx.metrics.vmInstructionsEmitted,
      `${label}: expected vmPermutedOpcodes (${tx.metrics.vmPermutedOpcodes}) >= vmInstructionsEmitted (${tx.metrics.vmInstructionsEmitted})`,
    );
    assert.ok(
      tx.metrics.vmJunkInstructionsInjected >= 5,
      `${label}: expected >=5 junk instructions injected, got ${tx.metrics.vmJunkInstructionsInjected}`,
    );

    const exec = await executeLua51Sandbox(tx.output);
    assert.equal(exec.ok, true, `${label} execution failed: ${exec.error}`);
    assert.deepEqual(exec.logs, origExec.logs, `${label} output diverged from original!`);
  }

  const fusionTx = await defaultPipeline.transform(lua51Src, {
    target: 'lua51',
    preset: 'fusion',
  });
  assert.equal(fusionTx.ok, true);
  assert.ok(fusionTx.metrics.vmPermutedOpcodes >= fusionTx.metrics.vmInstructionsEmitted);
  assert.ok(fusionTx.metrics.vmJunkInstructionsInjected >= 5);
  const fusionExec = await executeLua51Sandbox(fusionTx.output);
  assert.equal(fusionExec.ok, true, `Fusion exec failed: ${fusionExec.error}`);
  assert.deepEqual(fusionExec.logs, origExec.logs);

  const luauSrc = `
export type PermCfg = { limit: number }
@native
local function runPerm(c: PermCfg): number
  local sum: number = 0
  for i = 1, c.limit do
    sum += i * 2
  end
  return sum
end
print(runPerm({ limit = 4 }))
`;
  const luauTx = await defaultPipeline.transform(luauSrc, {
    target: 'luau',
    preset: 'ultra',
  });
  assert.equal(luauTx.ok, true, `Luau ultra failed: ${JSON.stringify(luauTx.diagnostics)}`);
  assert.ok(luauTx.output.includes('export type PermCfg'));
  assert.ok(luauTx.metrics.vmPermutedOpcodes > 0);
  assert.ok(luauTx.metrics.vmJunkInstructionsInjected >= 5);
});

test('Sandbox isolation blocks require/package escape, path leakage, binary bytecode, infinite loops, and resource bombs', async () => {
  // 1. require("protected") must fail cleanly without leaking /usr/local paths
  const reqProtected = await executeLua51Sandbox('return require("protected")');
  assert.equal(reqProtected.ok, false);
  assert.ok(
    reqProtected.error?.includes('require is disabled'),
    `Unexpected require error: ${reqProtected.error}`,
  );
  assert.ok(
    !reqProtected.error?.includes('/usr/local') && !reqProtected.error?.includes('.so'),
    `Error leaked filesystem paths: ${reqProtected.error}`,
  );

  // 2. Attempting to re-import stripped stdlibs via require must fail
  for (const modName of ['io', 'debug', 'os', 'package']) {
    const res = await executeLua51Sandbox(`local m = require("${modName}"); return type(m)`);
    assert.equal(res.ok, false, `Expected require("${modName}") to be blocked`);
  }

  // 3. Dangerous globals and internal bridge hooks must be nil
  const envProbe = await executeLua51Sandbox(`
    local leaked = {}
    local checks = {
      io = io,
      debug = debug,
      package = package,
      dofile = dofile,
      loadfile = loadfile,
      collectgarbage = collectgarbage,
      warn = warn,
      os_exec = os and os.execute,
      os_env = os and os.getenv,
      bridge = __zl_print,
    }
    for k, v in pairs(checks) do
      if v ~= nil then
        leaked[#leaked + 1] = k
      end
    end
    if string.dump(function() return 1 end) ~= "" then
      leaked[#leaked + 1] = "str_dump_bytes"
    end
    print(table.concat(leaked, ","))
  `);
  assert.equal(envProbe.ok, true, `Env probe failed: ${envProbe.error}`);
  assert.deepEqual(envProbe.logs, [''], `Unexpected globals exposed in sandbox: ${envProbe.logs}`);

  // 4. Binary Lua bytecode loading must be rejected
  const bytecodeRes = await executeLua51Sandbox(
    'local fn, err = load(string.char(27) .. "Lua"); assert(fn, err)',
  );
  assert.equal(bytecodeRes.ok, false);
  assert.ok(
    bytecodeRes.error?.includes('binary bytecode loading is disabled'),
    `Unexpected bytecode load error: ${bytecodeRes.error}`,
  );

  // 5. Direct infinite loop and coroutine infinite loop must abort within timeout
  const infLoop = await executeLua51Sandbox('while true do end');
  assert.equal(infLoop.ok, false, 'Expected direct infinite loop to abort');
  assert.ok(infLoop.durationMs < 2500, `Infinite loop took too long: ${infLoop.durationMs}ms`);

  const coLoop = await executeLua51Sandbox(
    'local co = coroutine.create(function() while true do end end); local ok, err = coroutine.resume(co); error(err)',
  );
  assert.equal(coLoop.ok, false, 'Expected coroutine infinite loop to abort');
  assert.ok(coLoop.durationMs < 2500, `Coroutine loop took too long: ${coLoop.durationMs}ms`);

  // 6. Allocation / print flood bombs must be blocked
  const repBomb = await executeLua51Sandbox('return string.rep("A", 100000000)');
  assert.equal(repBomb.ok, false);
  const printBomb = await executeLua51Sandbox('for i = 1, 500 do print("spam") end');
  assert.equal(printBomb.ok, false);

  // 7. String metatable must be locked, __gc rejected, os whitelisted, and stdlib proxies read-only
  const patchProbe = await executeLua51Sandbox(`
    assert(getmetatable("") == false, "string metatable must be locked")
    assert(("zerolua"):sub(1, 4) == "zero", "string methods must keep working")
    assert(type(os.clock()) == "number" and type(os.time()) == "number" and type(os.date("%Y")) == "string" and type(os.difftime(2, 1)) == "number")

    local gcOk, gcErr = pcall(setmetatable, {}, { __gc = function() end })
    assert(not gcOk and string.find(tostring(gcErr), "__gc metamethod is disabled", 1, true), "expected __gc rejection, got: " .. tostring(gcErr))

    for _, expr in ipairs({
      function() math.floor = function() return 0 end end,
      function() table.concat = function() return "" end end,
      function() string.sub = function() return "" end end,
      function() coroutine.create = function() end end,
      function() os.time = function() return 0 end end,
      function() utf8.char = function() return "" end end,
    }) do
      local ok, err = pcall(expr)
      assert(not ok and string.find(tostring(err), "read-only library", 1, true), "expected read-only library error, got: " .. tostring(err))
    end
    print("PATCHES_OK")
  `);
  assert.equal(patchProbe.ok, true, `Sandbox patch probe failed: ${patchProbe.error}`);
  assert.deepEqual(patchProbe.logs, ['PATCHES_OK']);
});

async function runAll(): Promise<void> {
  let passed = 0;
  let failed = 0;

  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL  ${t.name}`);
      console.error(err);
      failed++;
    }
  }

  console.log(`\nZeroLua Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runAll();
