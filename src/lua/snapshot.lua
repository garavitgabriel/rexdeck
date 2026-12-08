-- One session's terminal panes with agent status. Run: rex do -s SESSION snapshot.lua sid=SESSION --json
local sid = rex.args.sid
local out = {}
local view = rex.call("session.view", {session_id = sid}) or {}
local wl, focused = {}, {}
for i, w in ipairs(view.windows or {}) do
  wl[w.window_id] = (w.label ~= "" and w.label) or ("tab " .. i)
  if w.focused_block_id then focused[w.focused_block_id] = true end
end
local bl = rex.call("session.list_blocks", {session_id = sid}) or {}
for _, b in ipairs(bl.blocks or {}) do
  if b.creator_name == "com.superlogical.terminal" then
    local function m(name)
      local ok, r = pcall(rex.call, "block.method", {session_id = sid, block_id = b.block_id, method = name})
      if ok then return r end
    end
    table.insert(out, {
      session_id = sid, session = view.label or "",
      window_id = b.window_id, window = wl[b.window_id] or "",
      active_window = (b.window_id == view.active_window_id),
      focused = focused[b.block_id] or false,
      block_id = b.block_id, label = b.label or "",
      status = m("program_status"), pwd = m("pwd"), title = m("title"),
    })
  end
end
return out
