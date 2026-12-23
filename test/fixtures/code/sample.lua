--[[ Prints a receipt.
     It's two lines. ]]
local rate = 0.19 -- tax
local text = [==[
one ]] two
three]==]

local function total(cents)
  if cents == nil then return "it's free" end
  return ("%.2f"):format(cents * (1 + rate)) .. text
end

return { total = total }
