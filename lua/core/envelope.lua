-- ZeroLua Core Envelope Module (Schema v1.0)
-- Pure Lua module executed inside the embedded WASM Lua VM.

local M = {}

M.SCHEMA_VERSION = "1.0"

function M.validate_request(req)
  if type(req) ~= "table" then
    return false, "Request envelope must be a table"
  end
  if req.schemaVersion ~= M.SCHEMA_VERSION then
    return false, "Unsupported schemaVersion: " .. tostring(req.schemaVersion)
  end
  if type(req.source) ~= "string" then
    return false, "Envelope field 'source' must be a string"
  end
  if req.target ~= "lua51" and req.target ~= "luau" then
    return false, "Envelope field 'target' must be 'lua51' or 'luau'"
  end
  return true, nil
end

function M.make_response(ok, output, diagnostics)
  return {
    schemaVersion = M.SCHEMA_VERSION,
    ok = ok == true,
    output = output,
    diagnostics = diagnostics or {},
    luaVersion = _VERSION,
  }
end

return M
