// Settings for every rexdeck app. Nothing personal is hard-coded: paths, hubs and their
// commands live in ~/.config/rexdeck/config.json (or $REXDECK_CONFIG). See examples/config.json.
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const HOME = homedir()
export const SRC = dirname(fileURLToPath(import.meta.url))
export const CLI = join(SRC, "cli.ts")
export const STATE_DIR = join(process.env.XDG_STATE_HOME ?? join(HOME, ".local/state"), "rexdeck")
export const CONFIG_PATH = process.env.REXDECK_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "rexdeck/config.json")

/** A hub is an all-day chief session (one Claude session that runs your day). Everything about it is data. */
export type HubConfig = {
  label: string
  /** Matches the hub's Claude session: a regex tested against its session name. */
  sessionMatch?: string
  /** Where the hub keeps state. `kind` picks the reader; see src/hubs.ts. */
  state?: { kind: "kv" | "markdown-ledger"; path: string }
  /** Task list, optional. `pipe` = "- id | status | owner | area | due | added | text" lines.
   *  doneStatuses (default ["done"]): lines that show under DONE TODAY when their text mentions today's date. */
  tasks?: { kind: "pipe"; path: string; waitingStatuses?: string[]; activeStatuses?: string[]; doneStatuses?: string[]; yourOwner?: string; yourStatuses?: string[] }
  tickEvery?: number
  /** Folder of relay files (newest is shown). */
  relays?: { dir: string; glob?: string }
  /** Folder(s) of builder return files. */
  returns?: string[]
  /** Context % at which the hub relays: [warn, urgent]. */
  relayAt?: [number, number]
  /** Section headings for the markdown-ledger reader (matched loosely, case-insensitive). */
  sections?: { waiting?: string[]; running?: string[]; elsewhere?: string[]; done?: string[] }
  /** Hub menu (the cockpit's `m` key): key → text typed into the hub's pane. */
  commands?: Record<string, { label: string; send: string }>
  /** Item actions on the selected card, typed into the hub's pane: d done, w status, k snooze, t report an agent.
   *  `{id}` and `{text}` are filled from the item. Missing keys fall back to built-in wording. */
  itemCommands?: Partial<Record<"g" | "d" | "w" | "k" | "t" | "o" | "lg" | "lw" | "ld" | "lk" | "lo" | "s", string>>
  /** Item keys that type their text into the pane without pressing Enter, and jump you there to add to it. Default ["g"]. */
  draftKeys?: string[]
}

/** One of your own keys in the files view: `run` is a shell command, `send` is text typed (not sent) into a Claude
 *  session you pick. `{file}` in either is the open file's path. */
export type FileCommand = { label: string; run?: string; send?: string }

/** The one-character keys the files view uses itself, so `files.commands` can't have them. */
export const FILES_KEYS = [..."bcdeghijklnopqrstuvwxyzBCDEFGJKMNOPRSZ01[]/?+-~`,. "]

/** What a file is to the files view, for `files.followTypes`. */
export type FollowType = "markdown" | "html" | "pictures" | "code" | "text"

/** Regex strings (case-insensitive) that pick a builder return's "## " sections by meaning. */
export type ReturnHeadings = { questions: string; decisions: string; deviations: string; shipped: string }

export type Config = {
  builders: {
    returns: string[]; repos: string[]; packets?: string[]; scanRoot: string; days: number; silentHours: number; every: number
    /** Regex (case-insensitive) a return's section heading must match for its bullets to count as questions (shown on the card and in YOUR MOVE). */
    questionPattern: string
    /** Headings for the other return sections; a partial object keeps the defaults for the rest. */
    headings: ReturnHeadings
  }
  /** The files view: folders it opens without a PATH, names it leaves out, and the command its e key runs
   *  ({file} is the path; without it the path goes at the end). No editor: e edits the file in the view, as E always does.
   *  `browser` is the command its o key opens a page with ({url}, the same way; default `rex open`). `preview` is the
   *  server of those pages: the address it listens on (default 127.0.0.1) and the name in its links (default: that).
   *  Under `narrow` columns the list and the page show one at a time; 0 always shows both. Text over `maxSize` MB isn't shown.
   *  `follow` starts it opening each file that is written, of the `followTypes`, also in the ignored folders named in
   *  `followAlso`. `inlineImages`: the most rows a picture in a page takes (default 40% of the pane's), or false for none.
   *  `changes.since`: a branch or commit to compare the changed files with, in place of the last commit. */
  files: { roots: string[]; ignore: string[]; narrow: number; maxSize: number; follow: boolean; followTypes: FollowType[]; followAlso: string[]; inlineImages: false | { maxRows?: number }; changes?: { since?: string }; editor?: string; browser?: string; preview?: { bind?: string; host?: string }; commands: Record<string, FileCommand> }
  hubs: Record<string, HubConfig>
  defaultHub?: string
}

export const DEFAULT_HEADINGS: ReturnHeadings = { questions: "question|needs? you|to decide|blocked on", decisions: "decision|unilateral|\\bcalls?\\b", deviations: "deviation", shipped: "shipped" }

const DEFAULTS: Config = {
  builders: { returns: [], repos: [], scanRoot: "~/Projects", days: 14, silentHours: 3, every: 30, questionPattern: DEFAULT_HEADINGS.questions, headings: DEFAULT_HEADINGS },
  files: { roots: [], ignore: [], narrow: 90, maxSize: 20, follow: false, followTypes: ["markdown", "html", "pictures"], followAlso: [], inlineImages: {}, commands: {} },
  hubs: {},
}

export const expand = (p: string) => resolve(p.replace(/^~(?=$|\/)/, HOME))

export function loadConfig(): Config {
  let user: Partial<Config> = {}
  if (existsSync(CONFIG_PATH)) {
    try { user = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) } catch (e) { console.error(`rexdeck: bad config ${CONFIG_PATH}: ${(e as Error).message}`) }
  }
  const ub = (user.builders ?? {}) as Partial<Config["builders"]>
  const cfg: Config = {
    ...DEFAULTS, ...user, hubs: user.hubs ?? {},
    builders: { ...DEFAULTS.builders, ...ub, headings: { ...DEFAULT_HEADINGS, ...(ub.headings ?? {}) } },
    files: { ...DEFAULTS.files, ...(user.files ?? {}) },
  }
  // questionPattern is the short way to set headings.questions; it wins when both are set.
  if (typeof ub.questionPattern === "string") cfg.builders.headings.questions = ub.questionPattern
  cfg.builders.questionPattern = cfg.builders.headings.questions
  cfg.builders.returns = cfg.builders.returns.map(expand)
  cfg.builders.repos = cfg.builders.repos.map(expand)
  cfg.builders.scanRoot = expand(cfg.builders.scanRoot)
  cfg.files.roots = cfg.files.roots.map(expand)
  return cfg
}

/** argv helpers shared by the apps. */
export const argv = () => process.argv.slice(2)
export const opt = (name: string) => argv().flatMap((a, i, all) => (a === name && all[i + 1] ? [all[i + 1]!] : []))
