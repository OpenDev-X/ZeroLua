-- ZeroLua Hybrid Bridge Entrypoint (v1.0)
-- Dispatches probe, validate, and transform envelopes inside the WASM Lua VM.

local envelope = require("core.envelope")
local string_escape = require("transforms.string_escape")
local verifier = require("transforms.minify")

local M = {}

function M.handle(req)
  local ok_req, req_err = envelope.validate_request(req)
  if not ok_req then
    return envelope.make_response(false, nil, {
      {
        severity = "error",
        code = "ZL_LUA_ENVELOPE_INVALID",
        message = req_err,
        line = 1,
        column = 1,
      },
    })
  end

  if req.operation == "probe" then
    return envelope.make_response(true, "ready", {})
  end

  local diagnostics = {}
  local output = req.source

  if req.operation == "transform" and req.options and req.options.stringEscaping then
    output = string_escape.apply(output)
  end

  if req.target == "lua51" then
    local compiled, diag = verifier.verify_lua_chunk(output)
    if not compiled and diag then
      diagnostics[#diagnostics + 1] = diag
      return envelope.make_response(false, output, diagnostics)
    end
  end

  return envelope.make_response(true, output, diagnostics)
end

return M
