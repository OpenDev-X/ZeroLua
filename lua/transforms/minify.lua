-- ZeroLua Pure Lua Syntax & Load Verifier
-- Uses Lua's native chunk compiler (load) for Lua 5.1 target validation.

local M = {}

function M.verify_lua_chunk(source)
  local loader = load or loadstring
  if type(loader) ~= "function" then
    return true, nil
  end
  if type(source) ~= "string" or string.byte(source, 1) == 27 then
    return false, {
      severity = "error",
      code = "ZL_LUA_BINARY_DISALLOWED",
      message = "Binary Lua bytecode chunks are not permitted.",
      line = 1,
      column = 1,
    }
  end
  local fn, err = loader(source, "zerolua_chunk", "t", {})
  if fn == nil then
    local line_num = 1
    local matched = tostring(err):match(":(%d+):")
    if matched then
      line_num = tonumber(matched) or 1
    end
    return false, {
      severity = "error",
      code = "ZL_LUA_VM_SYNTAX",
      message = tostring(err),
      line = line_num,
      column = 1,
    }
  end
  return true, nil
end

return M
