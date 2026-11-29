-- ZeroLua Pure Lua String Literal Byte-Escape Transform
-- Encodes plain quoted string literals into decimal byte escapes (\DDD)
-- while preserving escape sequences and skipping Luau backtick interpolation.

local M = {}

local function decode_and_encode_quoted(src, start_pos, quote)
  local i = start_pos + 1
  local len = #src
  local bytes = {}
  local closed = false

  while i <= len do
    local ch = src:sub(i, i)
    if ch == quote then
      closed = true
      i = i + 1
      break
    elseif ch == "\\" then
      local nxt = src:sub(i + 1, i + 1)
      if nxt == "" then
        break
      elseif nxt == "n" then
        bytes[#bytes + 1] = 10
        i = i + 2
      elseif nxt == "r" then
        bytes[#bytes + 1] = 13
        i = i + 2
      elseif nxt == "t" then
        bytes[#bytes + 1] = 9
        i = i + 2
      elseif nxt == "a" then
        bytes[#bytes + 1] = 7
        i = i + 2
      elseif nxt == "b" then
        bytes[#bytes + 1] = 8
        i = i + 2
      elseif nxt == "f" then
        bytes[#bytes + 1] = 12
        i = i + 2
      elseif nxt == "v" then
        bytes[#bytes + 1] = 11
        i = i + 2
      elseif nxt == "\\" or nxt == '"' or nxt == "'" then
        bytes[#bytes + 1] = string.byte(nxt)
        i = i + 2
      elseif nxt:match("%d") then
        local digits = src:match("^%d%d?%d?", i + 1)
        local num = tonumber(digits) or 0
        bytes[#bytes + 1] = num % 256
        i = i + 1 + #digits
      else
        bytes[#bytes + 1] = string.byte(nxt)
        i = i + 2
      end
    else
      bytes[#bytes + 1] = string.byte(ch)
      i = i + 1
    end
  end

  if not closed then
    return nil, start_pos
  end

  local out = { quote }
  for idx = 1, #bytes do
    out[#out + 1] = string.format("\\%03d", bytes[idx])
  end
  out[#out + 1] = quote
  return table.concat(out), i
end

function M.apply(source)
  if type(source) ~= "string" then
    return source
  end

  local out = {}
  local i = 1
  local len = #source

  while i <= len do
    local ch = source:sub(i, i)

    -- Skip line comments and long comments
    if ch == "-" and source:sub(i, i + 1) == "--" then
      local eq = source:match("^%-%-%[(=*)%[", i)
      if eq ~= nil then
        local close_pat = "]" .. eq .. "]"
        local s_end, e_end = source:find(close_pat, i + 4 + #eq, true)
        if e_end then
          out[#out + 1] = source:sub(i, e_end)
          i = e_end + 1
        else
          out[#out + 1] = source:sub(i)
          break
        end
      else
        local nl = source:find("\n", i, true)
        if nl then
          out[#out + 1] = source:sub(i, nl)
          i = nl + 1
        else
          out[#out + 1] = source:sub(i)
          break
        end
      end
    -- Preserve long bracket strings
    elseif ch == "[" then
      local eq = source:match("^%[(=*)%[", i)
      if eq ~= nil then
        local close_pat = "]" .. eq .. "]"
        local _, e_end = source:find(close_pat, i + 2 + #eq, true)
        if e_end then
          out[#out + 1] = source:sub(i, e_end)
          i = e_end + 1
        else
          out[#out + 1] = source:sub(i)
          break
        end
      else
        out[#out + 1] = ch
        i = i + 1
      end
    -- Skip Luau interpolated strings
    elseif ch == "`" then
      local j = i + 1
      while j <= len do
        local c = source:sub(j, j)
        if c == "\\" then
          j = j + 2
        elseif c == "`" then
          j = j + 1
          break
        else
          j = j + 1
        end
      end
      out[#out + 1] = source:sub(i, j - 1)
      i = j
    -- Encode single/double quoted string literals
    elseif ch == '"' or ch == "'" then
      local encoded, next_i = decode_and_encode_quoted(source, i, ch)
      if encoded then
        out[#out + 1] = encoded
        i = next_i
      else
        out[#out + 1] = ch
        i = i + 1
      end
    else
      out[#out + 1] = ch
      i = i + 1
    end
  end

  return table.concat(out)
end

return M
