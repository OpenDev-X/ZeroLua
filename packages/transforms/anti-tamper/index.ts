import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import { parseSource } from '../../frontend/index.ts';
import type { Chunk } from '../../frontend/shared/ast.ts';

export const antiTamperPlugin: TransformPlugin = {
  id: 'anti-tamper',
  name: 'GalaxyProtector Anti-Tamper & Hook Guard',
  priority: 'P0',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Injects GalaxyProtector-inspired runtime integrity guards to detect hooked Lua builtins, active debug hooks, and tampered loader constants across Lua 5.1 and Luau.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.antiTamper;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const typeAliases = ast.body.filter((s) => s.type === 'TypeAliasStatement');
    const runtimeBody = ast.body.filter(
      (s) => s.type !== 'TypeAliasStatement' && s.type !== 'EmptyStatement',
    );

    if (runtimeBody.length === 0) {
      return { ast, applied: false, diagnostics: [] };
    }

    const tokenChars: number[] = [];
    const tokenLen = 10;
    const salt = crypto.randomInt(17, 199);
    let expectedAcc = 0;
    for (let i = 1; i <= tokenLen; i++) {
      const ch = crypto.randomInt(65, 91);
      tokenChars.push(ch);
      expectedAcc = (expectedAcc + ch * ((i % 7) + 1) + salt) % 65521;
    }
    const tokenStr = String.fromCharCode(...tokenChars);

    const guardLua = `
local function _gp_verify()
  local _gp_type = type
  local _gp_pcall = pcall
  local _gp_err = error
  local _gp_str = string
  local _gp_tbl = table
  local _gp_math = math
  if _gp_type(_gp_pcall) ~= "function" or _gp_type(_gp_err) ~= "function" or _gp_type(_gp_str) ~= "table" or _gp_type(_gp_tbl) ~= "table" or _gp_type(_gp_math) ~= "table" then
    _gp_err("ZeroLua tamper detected")
  end
  local _gp_byte = _gp_str.byte
  local _gp_char = _gp_str.char
  local _gp_concat = _gp_tbl.concat
  local _gp_floor = _gp_math.floor
  local _gp_tonum = tonumber
  local _gp_rawget = rawget
  local _gp_rawset = rawset
  local _gp_getmt = getmetatable
  local _gp_setmt = setmetatable
  if _gp_type(_gp_byte) ~= "function" or _gp_type(_gp_char) ~= "function" or _gp_type(_gp_concat) ~= "function" or _gp_type(_gp_floor) ~= "function" or _gp_type(_gp_tonum) ~= "function" or _gp_type(_gp_rawget) ~= "function" or _gp_type(_gp_rawset) ~= "function" or _gp_type(_gp_getmt) ~= "function" or _gp_type(_gp_setmt) ~= "function" then
    _gp_err("ZeroLua tamper detected")
  end
  local _gp_dump = _gp_str.dump
  if _gp_type(_gp_dump) == "function" then
    if _gp_pcall(_gp_dump, _gp_byte) or _gp_pcall(_gp_dump, _gp_char) or _gp_pcall(_gp_dump, _gp_concat) or _gp_pcall(_gp_dump, _gp_pcall) or _gp_pcall(_gp_dump, _gp_floor) or _gp_pcall(_gp_dump, _gp_rawget) or _gp_pcall(_gp_dump, _gp_setmt) then
      _gp_err("ZeroLua tamper detected")
    end
  end
  if _gp_type(debug) == "table" and _gp_type(debug.gethook) == "function" then
    local _gp_hook = debug.gethook()
    if _gp_hook ~= nil then
      _gp_err("ZeroLua tamper detected")
    end
  end
  local _gp_tok = "${tokenStr}"
  local _gp_acc = 0
  for _gp_i = 1, #_gp_tok do
    _gp_acc = (_gp_acc + _gp_byte(_gp_tok, _gp_i) * (((_gp_i) % 7) + 1) + ${salt}) % 65521
  end
  if _gp_acc ~= ${expectedAcc} then
    _gp_err("ZeroLua tamper detected")
  end
  return _gp_acc
end
if _gp_verify() ~= ${expectedAcc} then
  error("ZeroLua tamper detected")
end
`;

    const parsedGuard = parseSource(guardLua, ctx.target);
    if (parsedGuard.diagnostics.some((d) => d.severity === 'error')) {
      return {
        ast,
        applied: false,
        diagnostics: parsedGuard.diagnostics,
      };
    }

    ctx.stats.antiTamperGuards += 1;

    return {
      ast: {
        ...ast,
        body: [...typeAliases, ...parsedGuard.ast.body, ...runtimeBody],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
