// rexdeck-webpane <url>: a web page over the Rex pane it is started in. The program is the pane's own process: it draws
// a borderless window with a web view exactly over the pane, follows it, and ends with it. See README.md.
//
// What Rex shows is read: the session's layout from `rex window ls --json` (again after each change that `rex events`
// reports), the app's windows from the window server ten times a second. The one thing changed is this pane's own place,
// when asked to (`rex move`). Nothing listens, nothing is kept.
import AppKit
import WebKit

// ── geometry ─────────────────────────────────────────────────────────────────────────────
/** What Rex draws around a pane's text, in points. Measured on Rex 1.0.1, full screen with its sidebar open; every number
 *  can be set in config.json under webpane.insets. */
struct Insets: Equatable {
  var left = 182.0, top = 8.0, right = 8.0, bottom = 8.0
  /** The line on top of every pane, with its name and buttons. The page leaves it free. */
  var header = 36.0
  /** Between two panes. */
  var gap = 8.0
}

/** The part of a Rex window (screen points from the top left, as the window server has them) that its panes share. */
func contentArea(_ window: CGRect, _ i: Insets) -> CGRect {
  CGRect(x: window.minX + i.left, y: window.minY + i.top, width: max(0, window.width - i.left - i.right), height: max(0, window.height - i.top - i.bottom))
}

/** Where the page goes, as AppKit wants it: whole points from the bottom left of the first screen, whose height is `screenHeight`. */
func overlayFrame(window: CGRect, insets: Insets, rect: CGRect, screenHeight: Double) -> CGRect {
  let area = contentArea(window, insets)
  let x0 = (area.minX + rect.minX * area.width).rounded(), x1 = (area.minX + rect.maxX * area.width).rounded()
  let y0 = (area.minY + rect.minY * area.height + insets.header).rounded(), y1 = (area.minY + rect.maxY * area.height).rounded()
  return CGRect(x: x0, y: screenHeight - max(y0, y1), width: max(0, x1 - x0), height: max(0, y1 - y0))
}

// ── the session's layout ─────────────────────────────────────────────────────────────────
struct Layout: Decodable { let session_id: String; let label: String?; let windows: [Tab]? }
/** Rex's CLI calls a tab a window. Here a window is always the app's window on the screen. */
struct Tab: Decodable {
  let window_id: String, label: String?, focused_block_id: String?, tiled_zoomed_block_id: String?, zoomed_block_id: String?
  var layers: [Layer]?
  /** The name someone gave it. Without one the server says "Window <end of its id>" and the app shows something else. */
  var ownName: String? { label.flatMap { $0.isEmpty || $0 == "Window \(window_id.suffix(8))" ? nil : $0 } }
}
struct Layer: Decodable { let kind: String?, state: String?, bounds: [Double]?; var layout: Node? }
final class Node: Decodable {
  let block_id: String?, split: Split?
  init(_ block: String) { block_id = block; split = nil }
  init(_ s: Split) { block_id = nil; split = s }
}
struct Split: Decodable { let direction: String, ratio: Double, before: Node, after: Node }

/** A block's place in `area`. Each split takes the gap off first and divides the rest, so the rects in the layout, which
 *  know no gap, are some points off in a nested split. */
func place(_ block: String, in node: Node, area: CGRect, gap: Double) -> CGRect? {
  guard let s = node.split else { return node.block_id == block ? area : nil }
  var a = area, b = area
  if s.direction == "vertical" {
    a.size.height = max(0, area.height - gap) * s.ratio
    b.origin.y = a.maxY + gap; b.size.height = max(0, area.maxY - b.minY)
  } else {
    a.size.width = max(0, area.width - gap) * s.ratio
    b.origin.x = a.maxX + gap; b.size.width = max(0, area.maxX - b.minX)
  }
  return place(block, in: s.before, area: a, gap: gap) ?? place(block, in: s.after, area: b, gap: gap)
}

enum Spot: Equatable { case at(CGRect), covered(String) }
/** The block's rect as fractions of an area of `size`, or why nothing of it shows although its tab does. */
func spot(_ block: String, in tab: Tab, size: CGSize, gap: Double) -> Spot? {
  func unit(_ b: [Double]?) -> CGRect { b?.count == 4 ? CGRect(x: b![0], y: b![1], width: b![2], height: b![3]) : CGRect(x: 0, y: 0, width: 1, height: 1) }
  let layers = tab.layers ?? [], whole = CGRect(origin: .zero, size: size)
  for (n, layer) in layers.enumerated() {
    guard let root = layer.layout, size.width > 0, size.height > 0 else { continue }
    let b = unit(layer.bounds), area = CGRect(x: b.minX * size.width, y: b.minY * size.height, width: b.width * size.width, height: b.height * size.height)
    guard var r = place(block, in: root, area: area, gap: gap) else { continue }
    if tab.zoomed_block_id == block || tab.tiled_zoomed_block_id == block { r = whole }
    else if tab.zoomed_block_id != nil || (n == 0 && tab.tiled_zoomed_block_id != nil) { return .covered("another pane is zoomed") }
    if layer.state == "minimized" { return .covered("the pane is minimized") }
    // A page can't go between two of the app's panes: it would hide a floating one that lies over this pane.
    let over = tab.zoomed_block_id == block ? [] : layers[(n + 1)...].filter { $0.state != "minimized" && $0.layout != nil }.map { unit($0.bounds) }
    let f = CGRect(x: r.minX / size.width, y: r.minY / size.height, width: r.width / size.width, height: r.height / size.height)
    return over.contains { $0.intersects(f) } ? .covered("a floating pane is over it") : .at(f)
  }
  return nil
}

// ── moving round another pane ────────────────────────────────────────────────────────────
/** The places round a pane, in the order `v` takes them: the rexdeck views' (CYCLE in src/place.ts) without their own tab. */
enum Where: String, CaseIterable {
  case right, below, left, above
  func next(back: Bool) -> Where { Where.allCases[(Where.allCases.firstIndex(of: self)! + (back ? 3 : 1)) % 4] }
}
/** The size a rexdeck view without one of its own opens at, in percent. */
let usualSize = 45
func percent(_ n: Double) -> Int { Int(min(99, max(1, n.rounded()))) }

func panes(_ n: Node) -> [String] { n.split.map { panes($0.before) + panes($0.after) } ?? [n.block_id].compactMap { $0 } }
func panes(_ t: Tab) -> [String] { (t.layers ?? []).compactMap(\.layout).flatMap { panes($0) } }

/** The other side of the split `block` is one side of, and whether the block comes first in it. */
func otherSide(_ block: String, in n: Node) -> (node: Node, blockFirst: Bool)? {
  guard let s = n.split else { return nil }
  if s.before.block_id == block { return (s.after, true) }
  if s.after.block_id == block { return (s.before, false) }
  return otherSide(block, in: s.before) ?? otherSide(block, in: s.after)
}
func otherSide(_ block: String, in t: Tab) -> (node: Node, blockFirst: Bool)? { (t.layers ?? []).compactMap(\.layout).lazy.compactMap { otherSide(block, in: $0) }.first }

/** The pane a block that just started was split from. Rex doesn't say, but a split leaves the two side by side. */
func splitFrom(_ block: String, in t: Tab) -> String? { otherSide(block, in: t)?.node.block_id }

/** The pane a move goes round: the one the page was opened from while the session has it, else the tab's focused pane. When
 *  that is the page's own, as it is when `v` is pressed in it, the pane next to it. */
func anchor(of block: String, opener: String?, tab: Tab, tabs: [Tab]) -> String? {
  if let o = opener, o != block, tabs.contains(where: { panes($0).contains(o) }) { return o }
  let here = panes(tab)
  if let f = tab.focused_block_id, f != block, here.contains(f) { return f }
  func nearest(_ n: Node, first: Bool) -> String? { n.split.map { nearest(first ? $0.before : $0.after, first: first) } ?? n.block_id }
  return otherSide(block, in: tab).flatMap { nearest($0.node, first: $0.blockFirst) } ?? here.first { $0 != block }
}

/** Where `block` is as seen from `anchor`: the split that parts the two says it. Its size too, when it has that side to itself. */
func placed(_ block: String, from anchor: String, in n: Node) -> (at: Where, size: Int?)? {
  guard let s = n.split else { return nil }
  let before = panes(s.before), after = panes(s.after), first = before.contains(block), mine = first ? s.before : s.after
  if (first ? before : after).contains(anchor) { return placed(block, from: anchor, in: mine) }
  guard first || after.contains(block), (first ? after : before).contains(anchor) else { return nil }
  let at: Where = s.direction == "vertical" ? (first ? .above : .below) : (first ? .left : .right)
  return (at, mine.split == nil ? percent((first ? s.ratio : 1 - s.ratio) * 100) : nil)
}
func placed(_ block: String, from anchor: String, in t: Tab) -> (at: Where, size: Int?)? { (t.layers ?? []).compactMap(\.layout).lazy.compactMap { placed(block, from: anchor, in: $0) }.first }

/** The tab as `rex move <block> <to> <anchor> --ratio <size>` leaves it. nil when the two aren't in one layer: that isn't worked out. */
func moved(_ block: String, _ to: Where, of anchor: String, size: Int, in tab: Tab) -> Tab? {
  // The other side of the split it leaves takes that split's whole place.
  func without(_ n: Node) -> Node? {
    guard let s = n.split else { return n.block_id == block ? nil : n }
    guard let a = without(s.before) else { return s.after }
    guard let b = without(s.after) else { return a }
    return Node(Split(direction: s.direction, ratio: s.ratio, before: a, after: b))
  }
  func with(_ n: Node) -> Node {
    if let s = n.split { return Node(Split(direction: s.direction, ratio: s.ratio, before: with(s.before), after: with(s.after))) }
    guard n.block_id == anchor else { return n }
    let me = Node(block), first = to == .left || to == .above, part = Double(size) / 100
    return Node(Split(direction: to == .left || to == .right ? "horizontal" : "vertical", ratio: first ? part : 1 - part, before: first ? me : n, after: first ? n : me))
  }
  guard let i = tab.layers?.firstIndex(where: { l in l.layout.map { Set(panes($0)).isSuperset(of: [block, anchor]) } ?? false }), let left = without(tab.layers![i].layout!) else { return nil }
  var t = tab
  t.layers![i].layout = with(left)
  return t
}

// ── which of the app's windows shows the tab ─────────────────────────────────────────────
struct RexWindow: Equatable { let number: Int, pid: pid_t, title: String, bounds: CGRect }
enum Pick: Equatable { case window(Int), notShown, sameName, noNames }

/** A name without the signs in front of it: programs turn a spinner there, and the two sources are read at different moments. */
func bare(_ s: String) -> String {
  let t = s.drop { !$0.isLetter && !$0.isNumber }
  return t.isEmpty ? s : String(t)
}

/** The app names its window "<tab> - <session>". That name is the only thing that says which tab a window shows: every
 *  window has its own, and the session's active_window_id can be a different one again. */
func pick(_ windows: [RexWindow], tab: String, session: String, otherTabs: [String]) -> Pick {
  if !windows.isEmpty && windows.allSatisfy({ $0.title.isEmpty }) { return .noNames }
  guard let w = windows.first(where: { bare($0.title) == bare("\(tab) - \(session)") }) else { return .notShown }
  return otherTabs.contains { bare($0) == bare(tab) } ? .sameName : .window(w.number)
}

/** The app's windows on the screen now, front to back, and the whole list they come from. */
func screenWindows() -> (rex: [RexWindow], all: [[String: Any]]) {
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return (all.compactMap { w in
    guard w[kCGWindowOwnerName as String] as? String == "Rex", w[kCGWindowLayer as String] as? Int == 0, w[kCGWindowAlpha as String] as? Double ?? 0 > 0,
      let b = bounds(w), b.width >= 200, b.height >= 150, let n = w[kCGWindowNumber as String] as? Int, let pid = w[kCGWindowOwnerPID as String] as? pid_t else { return nil }
    return RexWindow(number: n, pid: pid, title: w[kCGWindowName as String] as? String ?? "", bounds: b)
  }, all)
}
/** AppKit measures every screen from the bottom of the first one, whichever screen a window is on. */
func firstScreenHeight() -> Double { NSScreen.screens.first.map { Double($0.frame.height) } ?? 0 }
func bounds(_ w: [String: Any]) -> CGRect? { (w[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } }

// ── rex, the config, the log ─────────────────────────────────────────────────────────────
let env = ProcessInfo.processInfo.environment, home = NSHomeDirectory()
let rexPath = (env["PATH"] ?? "").split(separator: ":").map { "\($0)/rex" }.first { FileManager.default.isExecutableFile(atPath: $0) }

func rexProcess(_ args: [String]) -> (Process, Pipe) {
  let p = Process(), out = Pipe()
  p.executableURL = URL(fileURLWithPath: rexPath!); p.arguments = args
  p.standardInput = FileHandle.nullDevice; p.standardOutput = out; p.standardError = FileHandle.nullDevice
  return (p, out)
}
func rexOutput(_ args: [String]) -> Data? {
  let (p, out) = rexProcess(["--timeout", "5s"] + args)
  guard (try? p.run()) != nil else { return nil }
  let data = out.fileHandleForReading.readDataToEndOfFile()
  p.waitUntilExit()
  return p.terminationStatus == 0 ? data : nil
}
func rexJSON(_ args: [String]) -> [String: Any]? { rexOutput(args).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }

/** What the app calls a tab without a name: the title of its focused pane, or that pane's program and folder. */
func paneName(_ block: String) -> String? {
  if let t = rexJSON(["block", "call", "-b", block, "title"])?["title"] as? String, !t.isEmpty { return t }
  let p = rexJSON(["block", "call", "-b", block, "process"])
  // Each on its own: a foreground that is null in the JSON is still a value.
  guard let run = p?["foreground"] as? [String: Any] ?? p?["child"] as? [String: Any], let name = run["name"] as? String else { return nil }
  let cwd = run["cwd"] as? String ?? ""
  return "\(name) \(cwd == home || cwd.hasPrefix(home + "/") ? "~" + cwd.dropFirst(home.count) : cwd)"
}

/** What config.json has under `webpane`. */
func readConfig() -> [String: Any] {
  let path = env["REXDECK_CONFIG"] ?? (env["XDG_CONFIG_HOME"] ?? home + "/.config") + "/rexdeck/config.json"
  guard let data = FileManager.default.contents(atPath: path) else { return [:] }
  guard let all = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { log("config \(path) isn't JSON, using the defaults"); return [:] }
  return all["webpane"] as? [String: Any] ?? [:]
}
/** Where a page first opens, for --open-beside: webpane.place and webpane.size. */
func readPlace() -> (Where, size: Int) {
  let c = readConfig(), name = c["place"] as? String, place = name.flatMap(Where.init)
  if c["place"] != nil && place == nil { log("webpane.place isn't right, below, left or above, using right") }
  return (place ?? .right, (c["size"] as? NSNumber).map { percent($0.doubleValue) } ?? usualSize)
}
func readInsets() -> Insets {
  var i = Insets()
  let set = readConfig()["insets"] as? [String: Any] ?? [:]
  func num(_ key: String, _ old: Double) -> Double { (set[key] as? NSNumber).map { max(0, $0.doubleValue) } ?? old }
  i.left = num("left", i.left); i.top = num("top", i.top); i.right = num("right", i.right); i.bottom = num("bottom", i.bottom)
  i.header = num("header", i.header); i.gap = num("gap", i.gap)
  return i
}

let logFile: Int32 = {
  let path = home + "/Library/Logs/rexdeck-webpane.log"
  let big = ((try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int ?? 0) > 1_000_000
  return open(path, O_WRONLY | O_CREAT | O_APPEND | (big ? O_TRUNC : 0), 0o600)
}()
let stamp: DateFormatter = { let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"; return f }()
func log(_ s: String) {
  let line = "\(stamp.string(from: Date())) [\(getpid())] \(s)\n"
  _ = line.withCString { write(logFile, $0, strlen($0)) }
}
func say(_ r: CGRect) -> String { "\(Int(r.minX)),\(Int(r.minY)),\(Int(r.width))x\(Int(r.height))" }
/** An address for the log, which stays on disk: no path, because a preview's path has its key in it. */
func origin(_ u: URL?) -> String { u.map { "\($0.scheme ?? "?")://\($0.host ?? "?")\($0.port.map { ":\($0)" } ?? "")" } ?? "-" }
func isWeb(_ u: URL?) -> Bool { ["http", "https"].contains(u?.scheme?.lowercased() ?? "") && !(u?.host ?? "").isEmpty }

// ── what is known about the pane ─────────────────────────────────────────────────────────
struct Known { var layout: Layout?, tab: Tab?, name: String?, otherNames: [String] = [], insets = Insets() }

func readLayout(_ block: String) -> Layout? { rexOutput(["window", "ls", "-s", block, "--json"]).flatMap { try? JSONDecoder().decode(Layout.self, from: $0) } }
func tab(of block: String, in l: Layout?) -> Tab? { l?.windows?.first { panes($0).contains(block) } }

/** Reads the layout and, for a tab without a name, what the app would call it and the other tabs. `titles` is what is
 *  already known, by block. Blocks on rex: not for the main thread. */
func look(block: String, titles: inout [String: String]) -> Known {
  var k = Known(insets: readInsets())
  k.layout = readLayout(block)
  let tabs = k.layout?.windows ?? []
  k.tab = tab(of: block, in: k.layout)
  guard let mine = k.tab else { return k }
  func name(_ t: Tab) -> String? {
    if let n = t.ownName { return n }
    guard let b = t.focused_block_id else { return nil }
    if titles[b] == nil { titles[b] = paneName(b) }
    return titles[b]
  }
  k.name = name(mine)
  k.otherNames = tabs.filter { $0.window_id != mine.window_id }.compactMap { mine.ownName == nil ? name($0) : $0.ownName }
  return k
}

let anotherTab = "another tab is showing"
enum Decision { case show(RexWindow, CGRect), hide(String) }
func decide(_ k: Known, block: String, windows: [RexWindow], screenHeight: Double, hold: Int? = nil) -> Decision {
  guard let layout = k.layout else { return .hide("rex doesn't answer") }
  guard let tab = k.tab else { return .hide("the pane is in no tab") }
  var number = hold
  switch pick(windows, tab: k.name ?? "", session: layout.label ?? "", otherTabs: k.otherNames) {
  case .window(let n): number = n
  case .noNames: return .hide("can't tell which tab Rex shows: its window names can't be read (they need Screen Recording for Rex, which this helper doesn't ask for)")
  case .sameName: return .hide("can't tell which tab Rex shows: another tab has the same name. Give this one its own")
  case .notShown: break
  }
  guard let w = windows.first(where: { $0.number == number }) else { return .hide(windows.isEmpty ? "no Rex window is on the screen" : anotherTab) }
  switch spot(block, in: tab, size: contentArea(w.bounds, k.insets).size, gap: k.insets.gap) {
  case .at(let r)?: return .show(w, overlayFrame(window: w.bounds, insets: k.insets, rect: r, screenHeight: screenHeight))
  case .covered(let why)?: return .hide(why)
  case nil: return .hide("the pane is in no tab")
  }
}

// ── the page's window ────────────────────────────────────────────────────────────────────
final class PageWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
  override func constrainFrameRect(_ r: NSRect, to screen: NSScreen?) -> NSRect { r }
}
final class PageView: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    super.willOpenMenu(menu, with: event)
    menu.items.removeAll { $0.identifier?.rawValue.contains("Download") ?? false }
  }
}

final class Helper: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let url: URL, block: String
  init(url: URL, block: String) { self.url = url; self.block = block }

  // The window: a thin strip on top, the page below it.
  let window = PageWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: .borderless, backing: .buffered, defer: false)
  lazy var page: PageView = {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = .nonPersistent()
    c.preferences.javaScriptCanOpenWindowsAutomatically = false
    return PageView(frame: .zero, configuration: c)
  }()
  let address = NSTextField(labelWithString: "")
  lazy var back = button("chevron.left", "Back", #selector(goBack))
  var watching: [NSKeyValueObservation] = [], activity: NSObjectProtocol?

  func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
    let b = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage(), target: self, action: action)
    b.isBordered = false; b.toolTip = label
    b.widthAnchor.constraint(equalToConstant: 24).isActive = true
    return b
  }
  func buildWindow() {
    // In Rex's own Space, also a full-screen one, at the level of any other window: never above other apps.
    window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
    window.level = .normal; window.hasShadow = false; window.isReleasedWhenClosed = false; window.animationBehavior = .none
    address.lineBreakMode = .byTruncatingMiddle; address.textColor = .secondaryLabelColor; address.font = .systemFont(ofSize: 11)
    address.setContentHuggingPriority(.defaultLow, for: .horizontal); address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    let strip = NSStackView(views: [back, button("arrow.clockwise", "Reload", #selector(reload)),
      button("arrow.up.and.down.and.arrow.left.and.right", "Move: right, below, left, above (shift: the other way round)", #selector(moveClicked)), address, button("xmark", "Close", #selector(close))])
    strip.edgeInsets = NSEdgeInsets(top: 0, left: 6, bottom: 0, right: 6); strip.spacing = 4
    page.navigationDelegate = self; page.uiDelegate = self
    let all = NSView()
    for v in [strip, page] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; all.addSubview(v) }
    NSLayoutConstraint.activate([
      strip.topAnchor.constraint(equalTo: all.topAnchor), strip.leadingAnchor.constraint(equalTo: all.leadingAnchor),
      strip.trailingAnchor.constraint(equalTo: all.trailingAnchor), strip.heightAnchor.constraint(equalToConstant: 24),
      page.topAnchor.constraint(equalTo: strip.bottomAnchor), page.leadingAnchor.constraint(equalTo: all.leadingAnchor),
      page.trailingAnchor.constraint(equalTo: all.trailingAnchor), page.bottomAnchor.constraint(equalTo: all.bottomAnchor),
    ])
    window.contentView = all
    watching = [
      page.observe(\.url, options: [.initial]) { [weak self] v, _ in self?.showAddress(); self?.draw() },
      page.observe(\.canGoBack, options: [.initial]) { [weak self] v, _ in self?.back.isEnabled = v.canGoBack },
    ]
    // Without a menu, copy and paste have no keys in the page. There is no Quit in it: q in the pane or the strip closes.
    let edit = NSMenu(title: "Edit"), item = NSMenuItem(), menu = NSMenu()
    for (title, action, key) in [("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
      edit.addItem(withTitle: title, action: Selector((action)), keyEquivalent: key)
    }
    item.submenu = edit; menu.addItem(NSMenuItem()); menu.addItem(item); NSApp.mainMenu = menu
  }

  @objc func goBack() { page.goBack() }
  @objc func reload() {
    problem = nil
    if page.url == nil { page.load(URLRequest(url: url)) } else { page.reload() }
    refresh()
  }
  @objc func close() { quit("closed from the strip") }
  @objc func moveClicked() { move(back: NSApp.currentEvent?.modifierFlags.contains(.shift) ?? false) }
  func showAddress() { address.stringValue = page.url?.absoluteString ?? "" }

  // ── moving
  /** The pane this was opened from. Only touched on `asking`. */
  var opener: String?, openerKnown = false
  func findOpener(_ k: Known) {
    guard !openerKnown, let tab = k.tab else { return }
    openerKnown = true
    let given = env["REXDECK_FROM"].flatMap { from in from != block && (k.layout?.windows ?? []).contains { panes($0).contains(from) } ? from : nil }
    opener = given ?? splitFrom(block, in: tab)
    log("opened from block=\(opener.map { "…\($0.suffix(8))" } ?? "unknown") (\(given != nil ? "REXDECK_FROM" : "the pane beside it"))")
  }
  /** The size --open-beside asked for, for the first two seconds. In the tab it shows, the app gives both sides of a new
   *  split the same size, whatever `rex split --ratio` said; `rex move --ratio` it leaves alone. Only touched on `asking`. */
  var wanted = env["REXDECK_SIZE"].flatMap(Double.init).map(percent)
  let started = Date()
  func putSizeRight(_ k: Known) {
    if Date().timeIntervalSince(started) > 2 { wanted = nil }
    guard let size = wanted, let from = opener, let tab = k.tab, let now = placed(block, from: from, in: tab), let has = now.size, has != size else { return }
    wanted = nil
    log("size \(has)% → \(size)%")
    if rexOutput(["move", block, now.at.rawValue, from, "--ratio", String(size)]) == nil { log("rex move failed") }
  }
  /** Puts this pane at the next place round the one it was opened from. Rex moves the pane with its program, so the page stays. */
  func move(back: Bool) {
    let over = shownOn, insets = known.insets, high = firstScreenHeight()
    asking.async { [self] in
      // Read now: with two quick presses the second must see where the first one went.
      let failed = moveNow(back: back, over: over, insets: insets, screenHeight: high)
      DispatchQueue.main.async { [self] in
        stuck = failed; draw(); refresh()
        guard let failed else { return showAddress() }
        // The page is over the pane's text, so the strip says it too.
        log(failed); address.stringValue = failed
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { self.showAddress() }
      }
    }
  }
  /** What went wrong, or nil. Blocks on rex. */
  func moveNow(back: Bool, over: RexWindow?, insets: Insets, screenHeight: Double) -> String? {
    let layout = readLayout(block)
    guard let tab = tab(of: block, in: layout) else { return "can't move: rex doesn't answer" }
    if [tab.zoomed_block_id, tab.tiled_zoomed_block_id].contains(block) { return "can't move: the pane is zoomed" }
    guard let anchor = anchor(of: block, opener: opener, tab: tab, tabs: layout?.windows ?? []) else { return "can't move: there is no other pane in this tab" }
    opener = anchor; openerKnown = true
    let now = placed(block, from: anchor, in: tab), to = now?.at.next(back: back) ?? .right, size = wanted ?? now?.size ?? readPlace().size
    wanted = nil
    var expect = "-"
    if let over, let t = moved(block, to, of: anchor, size: size, in: tab), case .at(let r)? = spot(block, in: t, size: contentArea(over.bounds, insets).size, gap: insets.gap) {
      expect = say(overlayFrame(window: over.bounds, insets: insets, rect: r, screenHeight: screenHeight))
    }
    log("move \(now?.at.rawValue ?? "elsewhere") → \(to.rawValue) of block=…\(anchor.suffix(8)) size=\(size)% expect=\(expect) loads=\(loads)")
    return rexOutput(["move", block, to.rawValue, anchor, "--ratio", String(size)]) == nil ? "can't move: rex move failed" : nil
  }

  // ── following the pane
  var known = Known(), titles: [String: String] = [:]
  var shownOn: RexWindow?, why = "starting", toCheck = false, lastLine = ""
  var unknownTitle = "", unknownSince = Date.distantPast
  let asking = DispatchQueue(label: "rex")
  var busy = false, again = false, looked = false

  /** Reads the layout again. A change during a read means one more read, not one per change. */
  func refresh() {
    if busy { again = true; return }
    busy = true
    var names = titles
    asking.async { [self] in
      let k = look(block: block, titles: &names)
      findOpener(k); putSizeRight(k)
      DispatchQueue.main.async { [self] in
        // A title that an event brought during the read is newer than the read.
        titles.merge(names) { event, _ in event }
        known = k; busy = false; looked = true
        if again { again = false; refresh() }
        tick()
        if k.layout == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.refresh() } }
      }
    }
  }

  func tick() {
    if !looked { return }
    let (windows, all) = screenWindows()
    var hold: Int?
    if known.tab != nil, known.tab?.ownName == nil {
      // A tab without a name is called after its focused pane, and that changes. A name nobody has is asked about once;
      // the page stays for the moment that takes.
      let names = ([known.name].compactMap { $0 } + known.otherNames).map { bare("\($0) - \(known.layout?.label ?? "")") }
      let strange = windows.map { bare($0.title) }.first { !names.contains($0) && !$0.isEmpty } ?? ""
      if strange != unknownTitle {
        unknownTitle = strange; unknownSince = Date()
        if !strange.isEmpty { known.tab?.focused_block_id.map { if $0 != block { titles[$0] = nil } }; refresh() }
      }
      if let w = windows.first(where: { $0.number == shownOn?.number }), bare(w.title) == strange, Date().timeIntervalSince(unknownSince) < 0.6 { hold = w.number }
    }
    switch decide(known, block: block, windows: windows, screenHeight: firstScreenHeight(), hold: hold) {
    case .hide(let reason):
      // For a tab without a name, a window whose name is nobody's may well be this tab: that isn't "another tab".
      let unsure = reason == anotherTab && known.tab?.ownName == nil && !unknownTitle.isEmpty
      hide(unsure ? "can't tell which tab Rex shows: this one has no name of its own. Give it one" : reason, rexIsThere: shownOn.map { s in windows.contains { $0.number == s.number } } ?? false)
    case .show(let w, let f): show(over: w, f, all)
    }
  }

  func show(over w: RexWindow, _ f: CGRect, _ all: [[String: Any]]) {
    // The window's own frame, not the last one asked for: macOS moves windows itself when a screen comes or goes.
    let moved = window.frame != f || shownOn == nil
    if moved {
      window.setFrame(f, display: true); toCheck = true
      logNew("frame computed=\(say(f)) overlay=\(say(window.frame)) \(window.frame == f ? "equal" : "DIFFERENT") rexWindow=\(w.number) at \(say(w.bounds))")
    }
    let fresh = shownOn?.number != w.number
    shownOn = w
    // Front to back: this window must come before Rex's, with no other app's window between the two.
    func index(_ n: Int) -> Int? { all.firstIndex { $0[kCGWindowNumber as String] as? Int == n } }
    let own = index(window.windowNumber), rex = index(w.number) ?? 0
    let between = own.map { $0 < rex && !all[$0..<rex].contains { ![w.pid, getpid()].contains($0[kCGWindowOwnerPID as String] as? pid_t ?? 0) && $0[kCGWindowLayer as String] as? Int == 0 } } ?? false
    if fresh || !between { window.order(.above, relativeTo: w.number) }
    if fresh { log("shown over rexWindow=\(w.number)"); toCheck = true; status("shown on this Mac's screen") }
    // `all` is from before a move, so the window server's own word on it comes with the next look.
    else if toCheck, !moved, let own, between {
      let b = bounds(all[own]) ?? .zero, up = CGRect(x: b.minX, y: firstScreenHeight() - b.maxY, width: b.width, height: b.height)
      // Different: the window server is still at it, so look again.
      toCheck = up != f
      logNew("on the screen \(say(up)) \(up == f ? "equal" : "DIFFERENT"), just above rexWindow=\(w.number)")
    }
  }
  /** For what is looked at ten times a second: a line only when it says something else than the one before. */
  func logNew(_ s: String) { if s != lastLine { lastLine = s; log(s) } }

  func hide(_ reason: String, rexIsThere: Bool) {
    if shownOn == nil && why == reason { return }
    let wasShown = shownOn != nil
    // The keyboard goes back only while Rex is on the screen: activating it elsewhere would switch Spaces.
    if wasShown && NSApp.isActive && rexIsThere { focusRex() }
    shownOn = nil; toCheck = false; lastLine = ""
    window.orderOut(nil)
    log("hidden: \(reason)")
    status("not shown: \(reason)")
  }

  func focusRex() {
    guard let pid = shownOn?.pid, let app = NSRunningApplication(processIdentifier: pid) else { return }
    NSApp.yieldActivation(to: app)
    log("keyboard back to Rex: \(app.activate(from: .current))")
  }

  // ── rex events: one line of JSON per event
  var events: Process?, rest = Data(), leaving = false
  func follow() {
    let (p, out) = rexProcess(["events", "-s", block, "--json"])
    rest = Data()
    out.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; return }
      DispatchQueue.main.async { self.read(d) }
    }
    p.terminationHandler = { _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if !self.leaving { log("rex events ended, starting it again"); self.follow(); self.refresh() } }
    }
    do { try p.run(); events = p } catch { log("rex events doesn't start: \(error.localizedDescription)") }
  }
  func read(_ d: Data) {
    rest.append(d)
    while let end = rest.firstIndex(of: 10) {
      let line = rest[rest.startIndex..<end]
      rest = Data(rest[rest.index(after: end)...])
      guard let e = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let event = (e["payload"] as? [String: Any])?["event"] as? [String: Any] else { continue }
      // Only this: every rex command also comes and goes as a client, so reading the layout on any event would never end.
      if event["type"] as? String == "session_view_changed" { refresh(); continue }
      guard event["type"] as? String == "block_event", let p = event["payload"] as? [String: Any], let b = p["block_id"] as? String, b != block else { continue }
      switch p["name"] as? String {
      case "title_changed": titles[b] = (p["payload"] as? [String: Any])?["title"] as? String
      case "process_changed": if titles[b] != nil { titles[b] = nil }
      default: continue
      }
      if titles[b]?.isEmpty ?? false { titles[b] = nil }
      if known.tab?.ownName == nil, b == known.tab?.focused_block_id { if let t = titles[b] { known.name = t } else { refresh() } }
    }
  }

  // ── the pane's own text and keys
  var problem: String?, stuck: String?, loads = 0, statusLine = "starting", tty = termios(), sources: [DispatchSourceProtocol] = []
  let isTTY = isatty(0) == 1 && isatty(1) == 1
  /** The pane's title, so that a tab without a name is called something only this pane has. */
  var title: String { "web \(url.host ?? "") \(block.suffix(4))" }
  func status(_ s: String) { why = s.hasPrefix("not shown: ") ? String(s.dropFirst(11)) : ""; statusLine = s; draw() }
  func draw() {
    guard isTTY else { return }
    let lines = [(page.url ?? url).absoluteString, statusLine, problem, stuck, "q close · r reload · o open in the browser · v move (V the other way round)"].compactMap { $0 }
    // Nothing a page says may reach the terminal as a control sequence.
    print("\u{1b}[H\u{1b}[2J" + lines.map { String($0.unicodeScalars.filter { $0.value >= 32 && !(127..<160).contains($0.value) }) }.joined(separator: "\r\n\r\n"), terminator: "")
    fflush(stdout)
  }
  func readKeys() {
    if isTTY {
      tcgetattr(0, &tty)
      var raw = tty
      raw.c_lflag &= ~tcflag_t(ICANON | ECHO)
      tcsetattr(0, TCSANOW, &raw)
      print("\u{1b}]2;\(title)\u{7}\u{1b}[?25l", terminator: "")
    }
    let keys = DispatchSource.makeReadSource(fileDescriptor: 0, queue: .main)
    keys.setEventHandler { [self] in
      var buf = [UInt8](repeating: 0, count: 64)
      let n = Darwin.read(0, &buf, buf.count)
      if n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN) { return quit("the pane closed") }
      if n != 1 { return } // an arrow or a paste
      switch UnicodeScalar(buf[0]) {
      case "q": quit("q")
      case "r": log("reload"); reload()
      case "o":
        let u = isWeb(page.url) ? page.url! : url
        asking.async { if rexOutput(["open", u.absoluteString]) == nil { DispatchQueue.main.async { self.problem = "rex open didn't open it"; self.draw() } } }
      case "v": move(back: false)
      case "V": move(back: true)
      default: break
      }
    }
    keys.resume(); sources.append(keys)
    for (sig, name) in [(SIGHUP, "the pane closed"), (SIGTERM, "stopped"), (SIGINT, "ctrl+c"), (SIGWINCH, "")] {
      signal(sig, SIG_IGN)
      let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      s.setEventHandler { [self] in if name.isEmpty { draw() } else { quit(name) } }
      s.resume(); sources.append(s)
    }
    signal(SIGPIPE, SIG_IGN)
  }
  func quit(_ reason: String) {
    leaving = true
    log("ended: \(reason)")
    events?.terminate()
    if shownOn != nil && NSApp.isActive { focusRex() }
    if isTTY { print("\u{1b}[?25h\u{1b}[H\u{1b}[2J", terminator: ""); fflush(stdout); tcsetattr(0, TCSANOW, &tty) }
    exit(0)
  }

  // ── start
  func applicationDidFinishLaunching(_ n: Notification) {
    log("started \(origin(url)) block=…\(block.suffix(8))")
    titles[block] = title
    buildWindow(); readKeys(); draw()
    page.load(URLRequest(url: url))
    follow(); refresh()
    // An app nobody has clicked is slowed down otherwise, and the page would trail behind its pane.
    activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "following a pane")
    let timer = Timer(timeInterval: 0.1, repeats: true) { [self] _ in tick() }
    RunLoop.main.add(timer, forMode: .common)
    // A click on Rex, or Rex coming to the front, puts its window over this one: don't wait for the next look.
    NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { self.tick() } }
    let center = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
      center.addObserver(forName: name, object: nil, queue: .main) { [self] _ in tick() }
    }
    var lastEsc = 0.0
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [self] e in
      guard e.keyCode == 53 else { lastEsc = 0; return e }
      if e.timestamp - lastEsc < 0.6 { lastEsc = 0; focusRex(); return nil }
      lastEsc = e.timestamp
      return e
    }
  }

  // ── what a page may do: http and https, in this one view
  func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
    // about: is a frame's own inline text. No target frame is a new window: createWebViewWith gets it, checked again there.
    let ok = !a.shouldPerformDownload && (isWeb(a.request.url) || (a.targetFrame?.isMainFrame == false && a.request.url?.scheme == "about"))
    if !ok { log("refused \(a.shouldPerformDownload ? "a download" : "a \(a.request.url?.scheme ?? "?"): address")") }
    decisionHandler(ok ? .allow : .cancel)
  }
  func webView(_ v: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
    let http = r.response as? HTTPURLResponse
    let file = http?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") ?? false
    if r.isForMainFrame, let http { log("page answered \(http.statusCode)") }
    if file || !r.canShowMIMEType { log("refused a download"); problem = "downloads are refused; o opens the page in the browser"; draw(); return decisionHandler(.cancel) }
    decisionHandler(.allow)
  }
  func webView(_ v: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self; d.cancel() }
  func webView(_ v: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self; d.cancel() }
  func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) { completionHandler(nil) }
  func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if isWeb(a.request.url) { v.load(a.request) }
    return nil
  }
  func webView(_ v: WKWebView, didReceive c: URLAuthenticationChallenge, completionHandler: @escaping @MainActor @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    // Certificates are checked as always. A password or a client certificate would come from the Keychain: none is given.
    completionHandler(c.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust ? .performDefaultHandling : .rejectProtectionSpace, nil)
  }
  func webView(_ v: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

  func webView(_ v: WKWebView, didFinish n: WKNavigation!) { problem = nil; loads += 1; log("page finished loading \(origin(v.url)) loads=\(loads)"); draw() }
  func webView(_ v: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed(e) }
  func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed(e) }
  func webViewWebContentProcessDidTerminate(_ v: WKWebView) { problem = "the page stopped; r loads it again"; log("the page's process ended"); draw() }
  func failed(_ e: Error) {
    let e = e as NSError
    // -999: another load took its place. 102: refused above.
    if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
    problem = "the page didn't load: \(e.localizedDescription)"; log("page failed \(e.domain) \(e.code)"); draw()
  }
}

// ── --selftest ───────────────────────────────────────────────────────────────────────────
func selftest() -> Bool {
  var good = true
  func check<T: Equatable>(_ name: String, _ got: T, _ want: T) {
    if got == want { print("ok    \(name)") } else { good = false; print("FAIL  \(name): \(got), not \(want)") }
  }
  func tab(_ json: String) -> Tab { try! JSONDecoder().decode(Tab.self, from: Data(json.utf8)) }
  func split(_ dir: String, _ ratio: Double, _ a: String, _ b: String) -> String { "{\"split\":{\"direction\":\"\(dir)\",\"ratio\":\(ratio),\"before\":\(a),\"after\":\(b)}}" }
  func leaf(_ id: String) -> String { "{\"block_id\":\"\(id)\"}" }
  func tiled(_ root: String, _ more: String = "", layers: String = "") -> Tab { tab("{\"window_id\":\"w\"\(more),\"layers\":[{\"kind\":\"tiled\",\"bounds\":[0,0,1,1],\"layout\":\(root)}\(layers)]}") }
  let none = Insets(left: 0, top: 0, right: 0, bottom: 0, header: 0, gap: 0), main = CGRect(x: 0, y: 0, width: 3440, height: 1440)
  func frame(_ t: Tab, _ window: CGRect, _ i: Insets) -> CGRect? {
    guard case .at(let r)? = spot("p", in: t, size: contentArea(window, i).size, gap: i.gap) else { return nil }
    return overlayFrame(window: window, insets: i, rect: r, screenHeight: 1440)
  }
  let half = split("horizontal", 0.5, leaf("a"), leaf("p")), quarter = split("horizontal", 0.5, leaf("a"), split("vertical", 0.5, leaf("b"), leaf("p")))
  let small = CGRect(x: 100, y: 200, width: 1000, height: 800)
  check("a full-window pane", frame(tiled(leaf("p")), small, none), CGRect(x: 100, y: 440, width: 1000, height: 800))
  check("a right half", frame(tiled(half), small, none), CGRect(x: 600, y: 440, width: 500, height: 800))
  check("a bottom-right quarter", frame(tiled(quarter), small, none), CGRect(x: 600, y: 440, width: 500, height: 400))
  // Left of the first screen and 1080 high, tops in line: AppKit has its bottom at 360.
  check("a second screen with a different height", frame(tiled(leaf("p")), CGRect(x: -1920, y: 0, width: 1920, height: 1080), none), CGRect(x: -1920, y: 360, width: 1920, height: 1080))
  check("non-zero insets", frame(tiled(half), small, Insets(left: 100, top: 20, right: 10, bottom: 30, header: 40, gap: 10)), CGRect(x: 650, y: 470, width: 440, height: 710))
  // Real panes of Rex 1.0.1 on a 3440x1440 screen, as the system's accessibility data gives their text areas.
  check("a measured full pane", frame(tiled(leaf("p")), main, Insets()), CGRect(x: 182, y: 8, width: 3250, height: 1388))
  let right = split("horizontal", 0.6, leaf("a"), split("horizontal", 0.5, leaf("b"), leaf("p")))
  check("a measured pane, three splits deep", frame(tiled(split("horizontal", 0.2546400273750771, leaf("c"), right)), main, Insets()), CGRect(x: 2954, y: 8, width: 478, height: 1388))
  let column = split("vertical", 0.3956678142655367, leaf("a"), split("vertical", 0.4381554736571801, leaf("p"), leaf("b")))
  check("a measured pane in a column", frame(tiled(split("horizontal", 0.2546400273750771, split("horizontal", 0.5, column, leaf("c")), leaf("d"))), main, Insets()), CGRect(x: 182, y: 492, width: 409, height: 336))

  let size = CGSize(width: 1000, height: 800), all = CGRect(x: 0, y: 0, width: 1, height: 1)
  check("zoomed: the whole window", spot("p", in: tiled(half, ",\"tiled_zoomed_block_id\":\"p\",\"zoomed_block_id\":\"p\""), size: size, gap: 8), .at(all))
  check("covered by a zoomed pane", spot("p", in: tiled(half, ",\"tiled_zoomed_block_id\":\"a\""), size: size, gap: 8), .covered("another pane is zoomed"))
  let float = ",{\"kind\":\"floating\",\"bounds\":[0.6,0.2,0.3,0.3],\"layout\":\(leaf("f"))}"
  check("covered by a floating pane", spot("p", in: tiled(half, layers: float), size: size, gap: 8), .covered("a floating pane is over it"))

  // Moving. The anchor has the right half of the window: 600,440 500x800 with no insets, and the page takes 45% of that.
  let beside = tiled(split("horizontal", 0.5, leaf("b"), split("horizontal", 0.55, leaf("a"), leaf("p"))))
  func around(_ w: Where, _ t: Tab = beside) -> Tab { moved("p", w, of: "a", size: 45, in: t) ?? t }
  check("place: right of the anchor", frame(around(.right), small, none), CGRect(x: 875, y: 440, width: 225, height: 800))
  check("place: below the anchor", frame(around(.below), small, none), CGRect(x: 600, y: 440, width: 500, height: 360))
  check("place: left of the anchor", frame(around(.left), small, none), CGRect(x: 600, y: 440, width: 225, height: 800))
  check("place: above the anchor", frame(around(.above), small, none), CGRect(x: 600, y: 880, width: 500, height: 360))
  func seen(_ t: Tab) -> String { placed("p", from: "a", in: t).map { "\($0.at) \($0.size ?? 0)" } ?? "-" }
  // Layouts as `rex move … --ratio 35` left them on Rex 1.0.1.
  check("place: read back from Rex's layouts", [split("horizontal", 0.65, leaf("a"), leaf("p")), split("vertical", 0.65, leaf("a"), leaf("p")), split("horizontal", 0.35, leaf("p"), leaf("a")), split("vertical", 0.35, leaf("p"), leaf("a"))].map { seen(tiled($0)) },
    ["right 35", "below 35", "left 35", "above 35"])
  func walk(back: Bool) -> [String] {
    var t = beside, out: [String] = []
    for _ in 0..<4 { t = around(placed("p", from: "a", in: t)!.at.next(back: back), t); out.append(seen(t)) }
    return out
  }
  check("v: four moves and back at the first", walk(back: false), ["below 45", "left 45", "above 45", "right 45"])
  check("V: the other way round", walk(back: true), ["above 45", "left 45", "below 45", "right 45"])
  func round(_ opener: String?, focused: String) -> String? {
    let t = tiled(split("horizontal", 0.5, leaf("b"), split("horizontal", 0.5, leaf("p"), split("vertical", 0.5, leaf("a"), leaf("c")))), ",\"focused_block_id\":\"\(focused)\"")
    return anchor(of: "p", opener: opener, tab: t, tabs: [t])
  }
  check("the anchor: the opener, else the focused pane, else the next one", [round("b", focused: "c"), round("gone", focused: "c"), round("gone", focused: "p"), round(nil, focused: "p")], ["b", "c", "a", "a"])
  check("the pane it was split from", [splitFrom("p", in: beside), splitFrom("p", in: tiled(leaf("p")))], ["a", nil])

  func win(_ n: Int, _ title: String) -> RexWindow { RexWindow(number: n, pid: 1, title: title, bounds: small) }
  check("two windows: the one that shows the tab", pick([win(1, "Notes - Work"), win(2, "Site - Work")], tab: "Site", session: "Work", otherTabs: ["Notes"]), .window(2))
  check("another tab is showing", pick([win(1, "Notes - Work")], tab: "Site", session: "Work", otherTabs: ["Notes"]), .notShown)
  check("a spinner in front of the name", pick([win(1, "⠂ Fix it - Work")], tab: "✳ Fix it", session: "Work", otherTabs: []), .window(1))
  check("two tabs of one name: not a guess", pick([win(1, "Site - Work")], tab: "Site", session: "Work", otherTabs: ["Site"]), .sameName)
  check("no window names: not a guess", pick([win(1, "")], tab: "Site", session: "Work", otherTabs: []), .noNames)
  return good
}

// ── main ─────────────────────────────────────────────────────────────────────────────────
func stop(_ message: String) -> Never { FileHandle.standardError.write(Data("rexdeck-webpane: \(message)\n".utf8)); exit(2) }

/** --open-beside: this program in a new pane next to a block, at webpane.place. Becomes `rex split`, so its output, its
 *  errors and its status are what the caller gets. */
func openBeside(_ args: [String]) -> Never {
  let quiet = args.contains("--focus=false"), rest = args.filter { $0 != "--focus=false" }
  guard rest.count == 2, !rest[0].isEmpty, isWeb(URL(string: rest[1])) else { stop("usage: rexdeck-webpane --open-beside <block or here> <http or https address> [--focus=false]") }
  // rexdeck runs files.browser without a shell, so nothing there turns $REX_BLOCK into the pane it runs in.
  guard let block = rest[0] == "here" ? env["REX_BLOCK"] : rest[0], !block.isEmpty else { stop("here is the Rex pane this runs in, and REX_BLOCK isn't set") }
  guard let rexPath else { stop("rex isn't on the PATH") }
  guard let me = Bundle.main.executablePath else { stop("can't tell where this program is") }
  let (place, size) = readPlace()
  // The new pane's environment comes from the Rex server, not from here.
  let more = ["REXDECK_FROM=\(block)", "REXDECK_SIZE=\(size)"] + (env["REXDECK_CONFIG"].map { ["REXDECK_CONFIG=\($0)"] } ?? [])
  let words = [rexPath, "split", "-b", block, "--split=\(place.rawValue)", "--ratio", String(size)] + (quiet ? ["--focus=false"] : []) + more.flatMap { ["--env", $0] } + ["--", me, rest[1]]
  var argv = words.map { strdup($0) } + [nil]
  execv(rexPath, &argv)
  stop("rex doesn't start: \(String(cString: strerror(errno)))")
}

let arg = CommandLine.arguments.count == 2 ? CommandLine.arguments[1] : ""
if arg == "--selftest" { exit(selftest() ? 0 : 1) }
if CommandLine.arguments.dropFirst().first == "--open-beside" { openBeside(Array(CommandLine.arguments.dropFirst(2))) }
if arg.isEmpty || (arg.hasPrefix("-") && arg != "--where") { stop("usage: rexdeck-webpane <http or https address> | --open-beside <block or here> <address> [--focus=false] | --where | --selftest") }
let target = URL(string: arg)
if arg != "--where" && !isWeb(target) { stop("only http: and https: addresses") }
guard let block = env["REX_BLOCK"], !block.isEmpty else { stop("start it in a Rex pane (REX_BLOCK isn't set)") }
guard rexPath != nil else { stop("rex isn't on the PATH") }

if arg == "--where" {
  var titles: [String: String] = [:]
  let k = look(block: block, titles: &titles), i = k.insets
  var out: [String: Any] = ["block": block, "insets": ["left": i.left, "top": i.top, "right": i.right, "bottom": i.bottom, "header": i.header, "gap": i.gap]]
  switch decide(k, block: block, windows: screenWindows().rex, screenHeight: firstScreenHeight()) {
  case .show(let w, let f): out["rexWindow"] = w.number; out["frame"] = ["x": f.minX, "y": f.minY, "width": f.width, "height": f.height]
  case .hide(let why): out["frame"] = NSNull(); out["why"] = why
  }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]), as: UTF8.self))
  exit(0)
}

let app = NSApplication.shared, helper = Helper(url: target!, block: block)
app.setActivationPolicy(.accessory)
app.delegate = helper
app.run()
