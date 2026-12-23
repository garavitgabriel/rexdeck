#!/bin/sh
# demo.sh — builds a fake rexdeck world under examples/demo/ (gitignored) so every view can be shown
# without anyone's real sessions, tasks or paths. Nothing outside examples/demo/ is touched, but for --stage.
#   sh examples/demo.sh                  → fresh demo world, prints the commands to view it
#   sh examples/demo.sh --stop           → stops the background `sleep` processes that stand in for live sessions
#   sh examples/demo.sh --stage          → fresh demo world, and a Rex session "rexdeck demo" laid out for pictures of it
#                                          (docs/recording.md has the shots). It stays in the background; --show goes to it.
#   sh examples/demo.sh --stage --stop   → closes that session and stops the stand-ins
#   sh examples/demo.sh --play           → writes a few files in the shop project, some seconds apart, to film following them
#   sh examples/demo.sh --play --reset   → puts the shop project back to how it was built
#   sh examples/demo.sh --stage --live   → the stage with one more tab, work: a real Claude Code session in the shop project, on
#                                          your account, beside the builders board and the files view. You type the requests
#   sh examples/demo.sh --stage --login  → once, before that: opens Claude Code's own sign-in for the demo, in a pane
#   sh examples/demo.sh --logout         → signs the demo out again
#
# What it makes (all under examples/demo/home, a fake $HOME):
#   .claude/sessions/<pid>.json   five "live" Claude sessions (pids of sleep processes started here)
#   .claude/.ctx/<id>             context % per session, as a status line would write it
#   .claude/projects/<slug>/*.jsonl  transcripts, incl. the hub "atlas" with three background agents:
#                                 one running, one finished and reported, one finished and never reported
#   notes/                        atlas's state file, task list, relay file, builder returns and a notes packet
#   code/shop/                    a git repo with two packets (one launched with a worktree, one not), and for the files
#                                 view: reports with pictures, linked docs, code, uncommitted changes and an ignored out/
#   config.json                   a rexdeck config pointing at all of the above
# --stage also links /tmp/rexdeck-demo to that home while it is open: a page's address has the whole path of its file
# in it, and the real one may have your name in it. With --live that is no link but the home itself, and examples/demo/home
# links to it: Claude Code shows and tells its model the real path of the folder it is in.
# The demo's sign-in, if there is one, is Claude Code's own and stays in examples/demo/claude when the rest is made anew.
# REXDECK_DEMO_STAGE and REXDECK_DEMO_AT give the session and that folder other names, so a test leaves an open stage alone.
set -e
cd "$(dirname "$0")"
EX="$PWD"
DEMO="$EX/demo"
H="$DEMO/home"
if [ -L "$H" ]; then H="$(cd "$H" 2>/dev/null && pwd -P)" || H="$DEMO/home"; fi # the live stage's
R="$H/code/shop"
PIDS="$DEMO/pids"
CLI="$(cd "$EX/.." && pwd)/src/cli.ts"
STAGE="${REXDECK_DEMO_STAGE:-rexdeck demo}"
AT="${REXDECK_DEMO_AT:-/tmp/rexdeck-demo}"
export GIT_CONFIG_GLOBAL=/dev/null # no name, signature or hook of yours in the demo's commits

stop() {
  if [ -f "$PIDS" ]; then
    # Only what is still one of ours: after a restart a number in this file can belong to any other program.
    while read -r p; do
      case "$(ps -o command= -p "$p" 2>/dev/null)" in "sleep 86400") kill "$p" 2>/dev/null || true ;; esac
    done < "$PIDS"
    rm -f "$PIDS"
  fi
}

# ── the shop project: what is committed, what isn't yet, and --play ─────────────────────────
picture() { node "$EX/demo-pictures.mjs" "$1" "$2"; }

shop_files() { # in the repo: the second commit
  mkdir -p docs/guides/payments docs/reference reports src
  cat > .gitignore <<'EOF'
out/
EOF
  cat > README.md <<'EOF'
# shop

A small made-up shop: a cart, a checkout and a weekly report.

- [Docs](docs/index.md)
- [This week's signups](reports/weekly-signups.md)
EOF
  cat > reports/weekly-signups.md <<'EOF'
---
title: Weekly signups
week: 6
owner: atlas
status: draft
---
# Weekly signups, week 6

**1,221 people signed up**, 60 more than last week. Search did most of it: the nightly [product index](../docs/guides/search.md) went live on Tuesday, and new products are found the same day.

![Signups by channel](signups-by-channel.png)

## By channel

| Channel | Signups | Last week | Change |
|---|---:|---:|---:|
| Search | 412 | 371 | +11% |
| Newsletter | 268 | 290 | −8% |
| Referral | 204 | 171 | +19% |
| Direct | 186 | 180 | +3% |
| Partners | 151 | 149 | +1% |
| **All** | **1,221** | **1,161** | **+5%** |

> The newsletter went out a day late. Its number should recover next week.

## After they sign up

Of every 100 new buyers, 85 confirm their address, 38 order and 14 order again ([as a moving chart](onboarding.gif)). The step to watch is the first order. A declined card ends one checkout in nine, and [one retry](../docs/guides/payments/retries.md) saves half of those.

## How to make this report

```sh
python3 src/weekly_signups.py --week 6 > reports/weekly-signups.md
```

## To do

- [x] Count referral signups on the day they arrive
- [x] Leave out test accounts
- [ ] Split search into brand and product words
- [ ] Add week 6 to the [dashboard](dashboard.html)
- [ ] Ask support about the late newsletter
EOF
  cat > reports/dashboard.html <<'EOF'
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shop dashboard, week 6</title>
<style>
  :root { color-scheme: light dark; --page: #f6f6f5; --card: #fff; --ink: #191919; --soft: #666; --line: #e4e4e2; --bar: #257de0; --up: #007a14; --down: #c22f30 }
  @media (prefers-color-scheme: dark) { :root { --page: #111; --card: #191919; --ink: #efefef; --soft: #9c9c9c; --line: #2e2e2e; --bar: #338ced; --up: #35c04b; --down: #f08081 } }
  * { box-sizing: border-box; margin: 0 }
  body { background: var(--page); color: var(--ink); font: 15px/1.5 system-ui, sans-serif; padding: 28px clamp(16px, 4vw, 48px) }
  main { max-width: 960px; margin: auto; display: grid; gap: 16px }
  h1 { font-size: 24px; line-height: 1.2 } h2 { font-size: 15px; margin-bottom: 8px }
  p, th, small { color: var(--soft) }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 16px }
  .tiles div, section { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px }
  .tiles b { display: block; font-size: 30px; line-height: 1.25; font-weight: 600 }
  .up { color: var(--up) } .down { color: var(--down) }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums }
  th { font-weight: 500; font-size: 13px; text-align: left } td, th { padding: 7px 0; border-top: 1px solid var(--line) } tr:first-child th { border: 0 }
  .n { text-align: right; width: 5.5em }
  .bar { width: 48%; padding-left: 14px } .bar i { display: block; height: 14px; border-radius: 0 4px 4px 0; background: var(--bar); width: calc(var(--n) / 412 * 100%) }
  tr:hover td { background: color-mix(in srgb, var(--bar) 9%, transparent) }
</style>
</head>
<body>
<main>
  <header><h1>Shop dashboard</h1><p>Week 6, made-up numbers for a made-up shop</p></header>
  <div class="tiles">
    <div><small>Signups</small><b>1,221</b><span class="up">▲ 5%</span> <small>on last week</small></div>
    <div><small>Confirmed</small><b>85%</b><span class="up">▲ 2 points</span></div>
    <div><small>First orders</small><b>464</b><span class="up">▲ 7%</span></div>
    <div><small>Declined cards</small><b>11%</b><span class="down">▲ 1 point</span></div>
  </div>
  <section>
    <h2>Signups by channel</h2>
    <table>
      <tr><th>Channel</th><th class="bar">This week</th><th class="n">Signups</th><th class="n">Change</th></tr>
      <tr><td>Search</td><td class="bar"><i style="--n:412"></i></td><td class="n">412</td><td class="n up">+11%</td></tr>
      <tr><td>Newsletter</td><td class="bar"><i style="--n:268"></i></td><td class="n">268</td><td class="n down">−8%</td></tr>
      <tr><td>Referral</td><td class="bar"><i style="--n:204"></i></td><td class="n">204</td><td class="n up">+19%</td></tr>
      <tr><td>Direct</td><td class="bar"><i style="--n:186"></i></td><td class="n">186</td><td class="n up">+3%</td></tr>
      <tr><td>Partners</td><td class="bar"><i style="--n:151"></i></td><td class="n">151</td><td class="n up">+1%</td></tr>
    </table>
  </section>
  <section>
    <h2>What changed</h2>
    <p>The product index is rebuilt every night, and a declined card is tried once more. Both have a page in the docs.</p>
  </section>
</main>
</body>
</html>
EOF
  picture signups reports/signups-by-channel.png
  picture onboarding reports/onboarding.gif
  cat > docs/index.md <<'EOF'
# Shop docs

How the shop works, for the people and the sessions that work on it.

## Guides

- [Checkout](guides/checkout.md): from a cart to a receipt
- [Payments: retries](guides/payments/retries.md): what happens to a declined card
- [Search](guides/search.md): the product index and its nightly rebuild

## Reference

- [Events](reference/events.md): every event the shop sends, with its fields

## Words we use

- **Declined card**: the bank said no. It may say yes a minute later.
- **Product index**: the list search looks in. It is not the product table.
- **Receipt**: the e-mail after a paid order, with a PDF.
EOF
  cat > docs/guides/checkout.md <<'EOF'
# Checkout

A checkout takes a cart, asks for a card and ends with a receipt.

## The steps

1. The cart is locked, so its prices can't change.
2. The total is worked out in [pricing.ts](../../src/pricing.ts): lines, then the discount, then shipping.
3. The card is charged. A declined card is [tried once more](payments/retries.md).
4. The order is saved, and `order.paid` is sent ([events](../reference/events.md#orderpaid)).
5. The receipt goes out.

## When it goes wrong

| What | The buyer sees | We do |
|---|---|---|
| Declined card, twice | "Try another card" | keep the cart for a day |
| Out of stock | the line in red | take it out of the total |
| Timeout | "Still working on it" | ask the bank, never charge again |

Back to the [docs](../index.md).
EOF
  cat > docs/guides/payments/retries.md <<'EOF'
# Payments: retries

One declined card in two goes through when it is tried again. So we try again, once.

## The rule

- A **soft** decline (no answer, limit reached) is retried after two seconds.
- A **hard** decline (stolen, closed) is not. The buyer is asked for another card.
- There is never a third try.

```ts
const outcome = await retry(charge, { times: 1, waitMs: 2000 })
if (outcome.declined) emit("card.declined", { cart, reason: outcome.reason })
```

## Why two seconds

Five seconds ran into the timeout of the [checkout](../checkout.md). One second was too early for two of the banks.

## See also

- [`card.declined` and `card.retried`](../../reference/events.md#carddeclined)
- [The docs](../../index.md)
EOF
  cat > docs/guides/search.md <<'EOF'
# Search

Search looks in the product index, a copy of the products made for finding things.

## The nightly rebuild

Every night at two the product index is built again from nothing. A new product used to wait a day; now it is found the next morning at the latest, and mostly within the hour.

1. Read the products that are for sale.
2. Split names and descriptions into words.
3. Write the new index beside the old one, then swap them.

A rebuild sends `index.rebuilt` ([events](../reference/events.md#indexrebuilt)). If it takes over ten minutes, somebody should look.

## What it doesn't do

It doesn't know a declined card from a paid one: orders are not in the product index.

Back to the [docs](../index.md).
EOF
  {
    printf '# Events\n\nEvery event the shop sends, in the order a purchase makes them. For where they come from, see [checkout](../guides/checkout.md), [retries](../guides/payments/retries.md) and [search](../guides/search.md).\n\n'
    n=1040
    while IFS='|' read -r name when field type means; do
      n=$((n + 1))
      printf '## %s\n\n%s\n\n| Field | Type | Meaning |\n|---|---|---|\n| `id` | string | its own number |\n| `%s` | %s | %s |\n\n```json\n{ "event": "%s", "id": "evt_%s", "%s": "…" }\n```\n\n' "$name" "$when" "$field" "$type" "$means" "$name" "$n" "$field"
    done <<'EOF'
visit.started|Somebody opened the shop.|page|string|the first page they saw
search.asked|Somebody searched.|words|string|what they typed
search.empty|A search found nothing in the product index.|words|string|what they typed
product.seen|A product's page was open for over two seconds.|sku|string|the product
cart.added|A product was put in the cart.|sku|string|the product
cart.removed|A product was taken out of the cart.|sku|string|the product
cart.left|A cart was not touched for an hour.|total|cents|what was in it
signup.started|The signup form was opened.|channel|string|where they came from
signup.done|Somebody signed up.|channel|string|where they came from
signup.confirmed|They clicked the link in the e-mail.|hours|number|how long it took
checkout.started|A cart was locked for a checkout.|cart|string|the cart
checkout.timeout|The bank didn't answer in time.|waited|seconds|how long we waited
card.declined|The bank said no.|reason|string|soft or hard
card.retried|A declined card was tried once more.|outcome|string|paid or declined
order.paid|The money is there.|total|cents|what was paid
order.shipped|The parcel left.|parcel|string|its number
order.returned|The parcel came back.|reason|string|what the buyer said
receipt.sent|The receipt went out.|order|string|the order
coupon.used|A coupon took something off.|code|string|the coupon
stock.low|Fewer than ten are left of a product.|sku|string|the product
stock.out|None are left.|sku|string|the product
index.rebuilt|The product index was built again.|products|number|how many are in it
index.late|A rebuild took over ten minutes.|minutes|number|how long it took
report.written|A weekly report was written.|week|number|the week
EOF
  } > docs/reference/events.md
  cat > docs/old-checkout.md <<'EOF'
# Checkout, the old way

Five steps, one of them a page that only said "thank you". Replaced by the [three-step checkout](guides/checkout.md).
EOF
  cat > src/cart.ts <<'EOF'
// The cart: lines of products, in the order they were added.
export type Line = { sku: string; name: string; price: number; count: number }

export const cart: Line[] = []

export function add(line: Omit<Line, "count">, count = 1): Line[] {
  const held = cart.find((l) => l.sku === line.sku)
  if (held) held.count += count
  else cart.push({ ...line, count })
  return cart
}

export function remove(sku: string): Line[] {
  const at = cart.findIndex((l) => l.sku === sku)
  if (at >= 0) cart.splice(at, 1)
  return cart
}
EOF
  cat > src/pricing.ts <<'EOF'
// What a cart costs: its lines, minus a discount, plus shipping. All in cents.
import type { Line } from "./cart.ts"

export type Discount = { code: string; percent: number; over?: number }

const FREE_SHIPPING_OVER = 50_00
const SHIPPING = 4_90

/** The sum of the lines, before anything is taken off. */
export function subtotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.count, 0)
}

/** What a discount takes off. */
export function discountOf(total: number, discount?: Discount): number {
  if (!discount) return 0
  if (discount.over && total < discount.over) return 0
  return Math.round((total * discount.percent) / 100)
}

/** Shipping is free over a limit. */
export function shippingFor(total: number): number {
  return total >= FREE_SHIPPING_OVER ? 0 : SHIPPING
}

export function totalOf(lines: Line[], discount?: Discount): number {
  const before = subtotal(lines)
  const after = before - discountOf(before, discount)
  return after + shippingFor(after)
}

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
EOF
  cat > src/signup_report.py <<'EOF'
"""Signups of a week by channel, as a markdown table."""
import argparse
import csv
from dataclasses import dataclass


@dataclass
class Channel:
    name: str
    now: int
    before: int

    @property
    def change(self) -> str:
        """How much more than last week, in percent."""
        if not self.before:
            return "new"
        return f"{(self.now - self.before) / self.before:+.0%}"


def read(path: str, week: int) -> list[Channel]:
    counts: dict[str, dict[int, int]] = {}
    with open(path, newline="") as rows:
        for row in csv.DictReader(rows):
            by_week = counts.setdefault(row["channel"], {})
            by_week[int(row["week"])] = int(row["signups"])
    found = [Channel(name, c.get(week, 0), c.get(week - 1, 0)) for name, c in counts.items()]
    return sorted(found, key=lambda c: c.now, reverse=True)


def table(channels: list[Channel]) -> str:
    lines = ["| Channel | Signups | Last week | Change |", "|---|---:|---:|---:|"]
    lines += [f"| {c.name} | {c.now:,} | {c.before:,} | {c.change} |" for c in channels]
    return "\n".join(lines)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--week", type=int, required=True)
    args.add_argument("--from", dest="path", default="signups.csv")
    asked = args.parse_args()
    print(table(read(asked.path, asked.week)))
EOF
  cat > src/stock.py <<'EOF'
"""Which products are running out, and when."""
from datetime import date, timedelta

LOW = 10  # under this many left, stock.low is sent


def days_left(stock: int, sold_per_day: float) -> float:
    return float("inf") if sold_per_day <= 0 else stock / sold_per_day


def runs_out(stock: int, sold_per_day: float, today: date) -> date | None:
    """The day the last one is sold, or None when nothing sells."""
    left = days_left(stock, sold_per_day)
    return None if left == float("inf") else today + timedelta(days=int(left))


def low(stocks: dict[str, int]) -> list[str]:
    return sorted(sku for sku, left in stocks.items() if left < LOW)
EOF
}

shop_work() { # in the repo: what isn't committed. One file each: changed, new, deleted, renamed; and the ignored out/
  git apply <<'EOF'
--- a/src/pricing.ts
+++ b/src/pricing.ts
@@ -11,11 +11,13 @@
   return lines.reduce((sum, line) => sum + line.price * line.count, 0)
 }
 
-/** What a discount takes off. */
+/** What a discount takes off: never more than half, whatever the coupon says. */
 export function discountOf(total: number, discount?: Discount): number {
   if (!discount) return 0
-  if (discount.over && total < discount.over) return 0
-  return Math.round((total * discount.percent) / 100)
+  const { percent, over = 0 } = discount
+  if (total < over) return 0
+  const off = Math.round((total * percent) / 100)
+  return Math.min(off, Math.floor(total / 2))
 }
 
 /** Shipping is free over a limit. */
EOF
  cat > src/coupons.ts <<'EOF'
// Coupons: a code, what it takes off, and until when.
import type { Discount } from "./pricing.ts"

type Coupon = Discount & { until: string }

const COUPONS: Coupon[] = [
  { code: "HELLO10", percent: 10, until: "2030-01-31" },
  { code: "BIGCART", percent: 20, over: 100_00, until: "2030-03-31" },
]

/** The coupon for what somebody typed: spaces and small letters are fine, a date that has passed is not. */
export function couponFor(typed: string, today: string): Discount | undefined {
  const code = typed.trim().toUpperCase()
  return COUPONS.find((c) => c.code === code && today <= c.until)
}
EOF
  rm docs/old-checkout.md
  git mv src/signup_report.py src/weekly_signups.py
  mkdir -p out
  cat > out/digest.md <<'EOF'
# Digest

Written by the nightly job. Git ignores this folder.

- Signups: 1,221
- First orders: 464
EOF
}

shop_reset() { # back to the second commit and the work on it. Only ever in the demo's own repo, never in one around it
  [ -f "$DEMO/start" ] && [ -d "$R/.git" ] || { echo "there is no demo world yet: sh examples/demo.sh" >&2; exit 1; }
  (
    cd "$R"
    export GIT_DIR="$R/.git" GIT_WORK_TREE="$R"
    git reset -q --hard "$(cat "$DEMO/start")" && git clean -fdxq
    shop_work
  )
}

play() { # what a session would do on a Friday: lines on the screen, files a few seconds apart
  [ -d "$R/reports" ] || { echo "there is no demo world yet: sh examples/demo.sh" >&2; exit 1; }
  say() { echo "$1"; sleep "$2"; }
  say "reading six weeks of orders…" 3
  say "writing the retention report…" 1
  cat > "$R/reports/retention.md" <<'EOF'
---
title: Retention
week: 6
owner: atlas
status: draft
---
# Who comes back

Of the buyers of week 0, **71%** came back in the first week.

| Week | Came back |
|---|---:|
| 1 | 71% |
| 2 | 58% |
EOF
  sleep 5
  say "adding weeks 3 to 6…" 1
  cat >> "$R/reports/retention.md" <<'EOF'
| 3 | 52% |
| 4 | 49% |
| 5 | 47% |
| 6 | 46% |

## What it says

After week 3 almost nobody leaves. The work is in the first two weeks:

- a receipt that says when the parcel comes
- one retry for a [declined card](../docs/guides/payments/retries.md)
EOF
  sleep 6
  say "drawing the chart…" 1
  picture retention "$R/reports/retention.png"
  sleep 6
  say "building the digest…" 1
  mkdir -p "$R/out"
  cat > "$R/out/digest.md" <<'EOF'
# Digest

Written by the nightly job. Git ignores this folder.

- Signups: 1,221
- First orders: 464
- **Still buying after six weeks: 46%**

The whole story is in [the retention report](../reports/retention.md).
EOF
  sleep 2
  echo "done: 2 reports, 1 chart"
}

# ── the stage: a Rex session with the views on this world ───────────────────────────────────
rex_() { "${REX_BIN:-rex}" "$@"; }
pick() { node -p "JSON.parse(require('fs').readFileSync(0, 'utf8'))$1"; }
stages() { rex_ --autostart=false ls --json 2>/dev/null | pick ".sessions.filter((s) => s.label === '$STAGE').map((s) => s.session_id).join('\n')" 2>/dev/null || true; }
not_from_it() { # closing the stage ends what runs in it, and that would be this script
  for s in $(stages); do
    if [ -n "$REX_BLOCK" ] && rex_ block ls -s "$s" --json | grep -qF "$REX_BLOCK"; then echo "this pane is on the stage itself: run that in another session" >&2; exit 1; fi
  done
}
close_stage() {
  for s in $(stages); do rex_ kill "$s" >/dev/null; done
  if [ -L "$AT" ]; then rm -f "$AT"
  elif [ -f "$AT/.rexdeck-demo" ]; then
    for i in 1 2 3 4 5; do rm -rf "$AT" 2>/dev/null; [ -e "$AT" ] || break; sleep 1; done # a session that is ending may still write
    if [ -L "$DEMO/home" ] && [ ! -e "$DEMO/home" ]; then rm -f "$DEMO/home"; fi
  fi
}

open_stage() { # tab "files": a shell and the files view. Tab "boards": builders, hub, context. In the background
  T="$DEMO/stage" B="$DEMO/stage/bin"
  # The home the shell and the files view are in. The boards use the folder's real name, as git does, and shorten it to ~.
  home="$AT"
  if [ -n "$live" ]; then home="$H" T="$H/.stage" B="$H/.local/bin"
  elif ! ln -s "$H" "$AT" 2>/dev/null; then home="$H"; echo "couldn't make $AT: the address of a page will show the real path of this folder" >&2; fi
  mkdir -p "$T" "$B"
  # What runs there gets this environment and nothing else of yours. It writes where it was by the folder's real name: a view
  # that ends after the link is gone would make a folder in its place.
  for p in node git; do printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v $p)" > "$B/$p"; done
  cat > "$B/rex" <<EOF
#!/bin/sh
# What a view opens in a pane of its own (v, a web page) belongs to the demo too.
rex="$(command -v "${REX_BIN:-rex}")"
case "\$1 \$2" in
  "window new") shift 2; exec "\$rex" window new --env "HOME=\$HOME" --env "XDG_STATE_HOME=\$XDG_STATE_HOME" --env "REXDECK_CONFIG=\$REXDECK_CONFIG" --env "REX_BIN=\$REX_BIN" "\$@" ;;
  "split "*) shift; exec "\$rex" split --env "HOME=\$HOME" --env "XDG_STATE_HOME=\$XDG_STATE_HOME" --env "REXDECK_CONFIG=\$REXDECK_CONFIG" --env "REX_BIN=\$REX_BIN" "\$@" ;;
esac
exec "\$rex" "\$@"
EOF
  cat > "$T/on" <<EOF
#!/bin/sh
# on HOME COMMAND…: a program on the stage
home="\$1"; shift
cd "\$home/code/shop" || exit 1
exec /usr/bin/env -i HOME="\$home" PWD="\$home/code/shop" USER=demo LOGNAME=demo SHELL=/bin/sh LANG=en_US.UTF-8 TMPDIR="\${TMPDIR:-/tmp}" \\
  PATH="$B:/usr/bin:/bin:/usr/sbin:/sbin" TERM="\$TERM" COLORTERM="\$COLORTERM" TERM_PROGRAM="\$TERM_PROGRAM" TERM_PROGRAM_VERSION="\$TERM_PROGRAM_VERSION" \\
  REX_SERVER="\$REX_SERVER" REX_BLOCK="\$REX_BLOCK" REX_BIN="$B/rex" REXDECK_FROM="\$REXDECK_FROM" REXDECK_CONFIG="$T/config.json" \\
  XDG_STATE_HOME="$H/.local/state" GIT_CONFIG_GLOBAL=/dev/null ENV="$T/shellrc" BASH_SILENCE_DEPRECATION_WARNING=1 "\$@"
EOF
  chmod +x "$T/on" "$B"/*
  cat > "$T/shellrc" <<EOF
PS1='shop $ '
set +o history 2>/dev/null
play() { REXDECK_DEMO_STAGE="$STAGE" REXDECK_DEMO_AT="$AT" sh "$EX/demo.sh" --play "\$@"; }
EOF
  # The demo's config, with the web pane for o when it is built here. Its page starts at the window's edge: the sidebar is hidden.
  node -e 'const [from, to, pane] = process.argv.slice(1), fs = require("node:fs"), c = JSON.parse(fs.readFileSync(from, "utf8"))
    if (fs.existsSync(pane)) { c.files.browser = `"${pane}" --open-beside here {url}`; c.webpane = { insets: { left: 8 } } }
    fs.writeFileSync(to, JSON.stringify(c, null, 2))' "$DEMO/config.json" "$T/config.json" "$(dirname "$CLI")/../webpane/build/rexdeck-webpane"

  shop="$home/code/shop"
  view() { rex_ "$@" | pick '.block_ids[0]'; }
  if [ -n "$login" ]; then open_login; return; fi
  if [ -n "$live" ]; then
    open_work
    shell=$(view window new files -s "$s" --focus=false --shell=none --json -- "$T/on" "$home" /bin/sh -i)
  else
    made=$(rex_ new "$STAGE" --window files --shell=none --json -- "$T/on" "$home" /bin/sh -i)
    s=$(echo "$made" | pick .session_id) shell=$(echo "$made" | pick '.initial_windows[0].block_ids[0]')
  fi
  rex_ block rename -s "$s" "$shell" shell >/dev/null
  files=$(view split -s "$s" -b "$shell" --split=right --ratio 66 --label files --shell=none --env "REXDECK_FROM=$shell" --json -- "$T/on" "$home" node "$CLI" files "$shop" --open "$shop/reports/weekly-signups.md")
  # One over the other: under 110 columns the first two lose the side by side parts they have in the README's pictures.
  builders=$(view window new boards -s "$s" --focus=false --shell=none --json -- "$T/on" "$H" node "$CLI" builders)
  rex_ block rename -s "$s" "$builders" builders >/dev/null
  hub=$(view split -s "$s" -b "$builders" --split=below --ratio 68 --label hub --focus=false --shell=none --json -- "$T/on" "$H" node "$CLI" hub atlas)
  context=$(view split -s "$s" -b "$hub" --split=below --ratio 50 --label context --focus=false --shell=none --json -- "$T/on" "$H" node "$CLI" context "$DOCS_SESSION")
  # Until it is on a screen a pane has 80 columns, whatever its share. Give each what it has in a window of 1600 by 1000.
  for p in "$shell 66 56" "$files 130 56" "$builders 198 16" "$hub 198 18" "$context 198 18"; do
    set -- $p; size "$@"
  done
}
size() { rex_ block call -s "$s" -b "$1" resize "{\"columns\":$2,\"rows\":$3}" >/dev/null || true; } # block, columns, rows

# ── the live stage: Claude Code itself, in the demo's home ──────────────────────────────────
live_home() { # the world is made in $AT itself, so that no path a session sees or prints has your name in it
  mkdir -m 700 "$AT" 2>/dev/null || { echo "$AT is there already and isn't this demo's: move it away, or close the stage it belongs to" >&2; exit 1; }
  : > "$AT/.rexdeck-demo"
  H="$(cd "$AT" && pwd -P)" R="$H/code/shop"
  ln -s "$H" "$DEMO/home"
  # Claude Code's folder for the demo. Only its sign-in and its .claude.json outlive a stage; neither is read here.
  mkdir -p -m 700 "$DEMO/claude"
  find "$DEMO/claude" -mindepth 1 -maxdepth 1 ! -name .credentials.json ! -name .claude.json -exec rm -rf {} +
  ln -s "$DEMO/claude" "$H/.claude"
  # The shop is a folder this script made: Claude Code need not ask whether you trust it. It writes this same line when you say yes.
  # Before the first `claude`, which makes this file if there is none.
  if [ ! -f "$DEMO/claude/.claude.json" ]; then printf '{ "installMethod": "native", "projects": { "%s": { "hasTrustDialogAccepted": true } } }\n' "$H/code/shop" > "$DEMO/claude/.claude.json"; fi
}
claude_command() { # `claude` on the stage: with a folder of its own, and nothing of yours on its screen
  mkdir -p "$H/.local/bin" "$H/.local/lib"
  real="$(command -v claude || true)"
  if [ -z "$real" ]; then rm -rf "$AT"; rm -f "$DEMO/home"; echo "claude isn't on the PATH: the live stage needs Claude Code" >&2; exit 1; fi
  cat > "$H/.local/bin/claude" <<EOF
#!/bin/sh
export CLAUDE_CONFIG_DIR="$H/.claude" SHELL=/bin/bash IS_DEMO=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
exec "$real" "\$@"
EOF
  chmod +x "$H/.local/bin/claude"
}
claude_settings() { # what the demo's sessions may do: read and edit the shop and run commands in a sandbox without network
  H="$H" DEMO="$DEMO" YOURS="$HOME" node -e 'const fs = require("node:fs"), path = require("node:path"), { H, DEMO, YOURS } = process.env
    const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n"), dir = H + "/.claude"
    const places = [H + "/code"]
    write(dir + "/settings.json", {
      model: "claude-haiku-5-5", theme: "dark",
      statusLine: { type: "command", command: "echo shop" },
      spinnerTipsEnabled: false, autoMemoryEnabled: false, disableAgentView: true, disableRemoteControl: true,
      disableClaudeAiConnectors: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false,
      permissions: {
        defaultMode: "dontAsk",
        allow: ["Read(~/code/**)", "Edit(~/code/**)"],
        deny: ["WebFetch", "WebSearch", "Agent", "Read(~/.claude/**)", ...["rex", "claude", "whoami", "id", "hostname", "env", "printenv", "ls -l"].map((c) => `Bash(${c} *)`)],
        additionalDirectories: places,
        blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      },
      sandbox: {
        enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
        network: { allowedDomains: [], strictAllowlist: true },
        filesystem: { allowWrite: places, denyRead: [YOURS], allowRead: [path.dirname(path.dirname(fs.realpathSync(process.execPath))), DEMO + "/claude/shell-snapshots"] },
      },
    })'
}
claude_md() { # in the repo: what the shop is
  cat > CLAUDE.md <<'EOF'
# shop

A small made-up shop: a cart, a checkout and a weekly report. TypeScript that Node runs as it is; no packages, no network.

- `src/`: the cart, the prices, the coupons, and two Python scripts. A test sits beside its file, `src/cart.test.ts`: `node --test src/cart.test.ts`.
- `docs/`: how it works, starting at `docs/index.md`.
- `reports/`: reports in markdown, each with its chart beside it. `reports/weekly-signups.md` is a good example.

## How to work here

- Say little: one short sentence before a step, two at the end.
- Write paths from the project, `reports/weekly-signups.md`, never in full.
- Use Read, Write and Edit for files.
- Don't commit, unless you are asked to.

## A report

Draw its chart first: `chart reports/<name>.png "Title" "Name=412" "Other name=268"` (one to eight bars; `71%` for percents).
Then write `reports/<name>.md`: a title, one sentence with the result, the chart as `![Title](<name>.png)`, a small table, what it
means. Under 30 lines.

## Numbers

All made up, and all there are.

- Signups by channel, week 6: in `reports/weekly-signups.md`.
- Carts, of 1,000: 910 are saved at the first try. One more try saves 72 of the other 90.
- Declined cards, of 1,000 checkouts: 110. One retry saves 55 of them.
EOF
}
chart_command() { # for the session: `chart FILE.png "Title" "Name=Number"…`
  cp "$EX/demo-pictures.mjs" "$H/.local/lib/pictures.mjs"
  printf '#!/bin/sh\nexec node "%s" bars "$@"\n' "$H/.local/lib/pictures.mjs" > "$H/.local/bin/chart"
  chmod +x "$H/.local/bin/chart"
}
open_work() { # tab "work": the session, and beside it the builders board over the files view, which follows
  made=$(rex_ new "$STAGE" --window work --shell=none --json -- "$T/on" "$home" claude -n atlas)
  s=$(echo "$made" | pick .session_id) chief=$(echo "$made" | pick '.initial_windows[0].block_ids[0]')
  size "$chief" 78 56
  rex_ block rename -s "$s" "$chief" atlas >/dev/null
  board=$(view split -s "$s" -b "$chief" --split=right --ratio 60 --label builders --focus=false --shell=none --json -- "$T/on" "$home" node "$CLI" builders --every 5)
  follow=$(view split -s "$s" -b "$board" --split=below --ratio 60 --label files --focus=false --shell=none --env "REXDECK_FROM=$chief" --json -- "$T/on" "$home" node "$CLI" files "$shop" --follow --open "$shop/reports/weekly-signups.md")
  size "$board" 118 22; size "$follow" 118 33
}
open_login() { # one pane with Claude Code's own sign-in. Nothing here reads what it keeps
  cat > "$T/sign-in" <<'EOF'
#!/bin/sh
echo "Signing the demo in to Claude Code. This is Claude Code's own sign-in: your browser opens, you say yes there."
echo "If it gives you a code, paste it here. The demo's sessions then use your account; your own sign-in stays as it is."
echo
claude auth login
echo
if claude auth status >/dev/null 2>&1; then echo "Done. Next, in another session:  sh examples/demo.sh --stage --live"; else echo "Not signed in. To try again:  sh examples/demo.sh --stage --login"; fi
exec sleep 86400
EOF
  made=$(rex_ new "$STAGE" --window "sign in" --shell=none --json -- "$T/on" "$home" /bin/sh "$T/sign-in")
  s=$(echo "$made" | pick .session_id)
}
logout() {
  made=""
  if [ ! -f "$AT/.rexdeck-demo" ]; then live_home; made=1; fi
  claude_command
  "$H/.local/bin/claude" auth logout || true
  if [ -n "$made" ]; then rm -rf "$AT"; rm -f "$DEMO/home"; fi
  rm -rf "$DEMO/claude"
}

show_stage() { # in every Rex app that is connected
  for c in $(rex_ client ls --json | pick '.clients.filter((c) => c.info?.kind === "app").map((c) => c.client_id).join("\n")'); do
    rex_ -C "$c" do session.select "session_id=$s" >/dev/null || echo "Rex didn't go there: pick \"$STAGE\" in its list of sessions" >&2
  done
}

on_stage="" show="" end="" replay="" reset="" live="" login="" out=""
for a in "$@"; do
  case "$a" in
    --stage) on_stage=1 ;; --show) show=1 ;; --stop) end=1 ;; --play) replay=1 ;; --reset) reset=1 ;;
    --live) live=1 ;; --login) login=1 live=1 ;; --logout) out=1 ;;
    *) echo "demo.sh: $a? It takes --stage [--live | --login] [--show], --play [--reset], --logout, --stop or nothing" >&2; exit 2 ;;
  esac
done
if [ -n "$live" ] && [ -z "$on_stage" ]; then echo "demo.sh: --live and --login go with --stage" >&2; exit 2; fi

if [ -n "$end" ]; then
  if [ -n "$on_stage" ] && command -v "${REX_BIN:-rex}" >/dev/null 2>&1; then not_from_it; close_stage; echo "the stage is closed"; fi
  stop
  echo "demo sessions stopped (the files under examples/demo stay; delete the folder any time)"
  exit 0
fi
if [ -n "$out" ]; then
  if [ -n "$(stages)" ]; then echo "close the stage first: sh examples/demo.sh --stage --stop" >&2; exit 1; fi
  mkdir -p "$DEMO"; if [ -L "$DEMO/home" ] && [ ! -e "$DEMO/home" ]; then rm -f "$DEMO/home"; fi
  if [ -e "$DEMO/home" ]; then mv "$DEMO/home" "$DEMO/home.kept"; fi
  logout
  if [ -e "$DEMO/home.kept" ]; then mv "$DEMO/home.kept" "$DEMO/home"; fi
  echo "the demo is signed out"
  exit 0
fi
if [ -n "$replay" ]; then
  if [ -n "$reset" ]; then shop_reset; echo "the shop project is as it was"; else play; fi
  exit 0
fi
if [ -n "$on_stage" ]; then
  command -v "${REX_BIN:-rex}" >/dev/null 2>&1 || { echo "demo.sh --stage opens a session in Rex, and rex isn't on the PATH. Without --stage the demo needs no Rex." >&2; exit 1; }
  not_from_it
  close_stage
fi

stop
mkdir -p "$DEMO"
find "$DEMO" -mindepth 1 -maxdepth 1 ! -name claude -exec rm -rf {} + # claude: the demo's sign-in
H="$DEMO/home" R="$DEMO/home/code/shop" HUB=atlas
if [ -n "$live" ]; then
  live_home; claude_command; HUB="daily hub" # here a real session is called atlas
  if [ -z "$login" ] && ! "$H/.local/bin/claude" auth status >/dev/null 2>&1; then
    rm -rf "$AT"; rm -f "$DEMO/home"
    echo "the demo isn't signed in to Claude Code. Once:  sh examples/demo.sh --stage --login" >&2
    exit 1
  fi
fi
mkdir -p "$H/.claude/sessions" "$H/.claude/.ctx" "$H/.claude/projects" "$H/notes/returns" "$H/notes/hub" "$H/code"

# ── live sessions: each is a sleep process whose pid goes in a session file ─────────────────
live() { nohup sleep 86400 >/dev/null 2>&1 & echo $! >> "$PIDS"; echo $!; }
P_ATLAS=$(live); P_API=$(live); P_DOCS=$(live); P_SEARCH=$(live); P_LINT=$(live)

# ── sandbox repo with two packets, one launched (worktree + commits + return), one not ──────
git init -q -b main "$R"
(
  cd "$R"
  git config user.email demo@example.com && git config user.name demo
  mkdir -p src packets/r1
  echo "# shop" > README.md && echo "export const cart = []" > src/cart.ts
  cat > packets/r1/01-checkout-retry.md <<EOF
---
packet: r1-01
run: r1
branch: r1/01-checkout-retry
worktree: ../shop-wt/r1-01-checkout-retry
chief: atlas
launch: git worktree add ../shop-wt/r1-01-checkout-retry -b r1/01-checkout-retry && cd ../shop-wt/r1-01-checkout-retry && claude -n 'shop r1-01 builder' -- '/goal Do the packet at packets/r1/01-checkout-retry.md'
---
# Checkout: retry failed card payments once

## Why
A declined-then-approved card is the most common support ticket.

## Done when
- \`npm test\` passes, including a new retry test.
EOF
  cat > packets/r1/02-search-index.md <<EOF
---
packet: r1-02
run: r1
branch: r1/02-search-index
worktree: ../shop-wt/r1-02-search-index
chief: atlas
launch: git worktree add ../shop-wt/r1-02-search-index -b r1/02-search-index && cd ../shop-wt/r1-02-search-index && claude -n 'shop r1-02 builder' -- '/goal Do the packet at packets/r1/02-search-index.md'
---
# Search: nightly product index rebuild

## Why
Search results lag new products by a day.

## Done when
- A rebuild job exists and \`npm test\` passes.
EOF
  cat > packets/r1/03-receipts.md <<EOF
---
packet: r1-03
run: r1
branch: r1/03-receipts
worktree: ../shop-wt/r1-03-receipts
chief: atlas
launch: git worktree add ../shop-wt/r1-03-receipts -b r1/03-receipts && cd ../shop-wt/r1-03-receipts && claude -n 'shop r1-03 builder' -- '/goal Do the packet at packets/r1/03-receipts.md'
---
# Receipts: email a PDF receipt after checkout

## Done when
- A receipt email is sent in the checkout test.
EOF
  git add . && git commit -qm "init shop + r1 packets"
  if [ -n "$live" ]; then claude_md; fi
  shop_files && mkdir -p site && cp "$EX/demo-landing.html" site/index.html && git add . && git commit -qm "docs, the weekly report, prices and the landing page"
  git rev-parse HEAD > "$DEMO/start"
  # r1-01: launched, committed, returned with questions.
  git worktree add -q -b r1/01-checkout-retry "$H/code/shop-wt/r1-01-checkout-retry" main
  cd "$H/code/shop-wt/r1-01-checkout-retry"
  echo "export const retry = (n = 1) => n" >> src/cart.ts && git add . && git commit -qm "checkout: retry a declined card once"
  echo "// test" > src/cart.test.ts && git add . && git commit -qm "checkout: retry test"
  # r1-02: launched, a builder is working in it right now (a live session sits in this worktree).
  cd "$R"
  git worktree add -q -b r1/02-search-index "$H/code/shop-wt/r1-02-search-index" main
  cd "$H/code/shop-wt/r1-02-search-index"
  echo "export const rebuild = () => {}" > src/search.ts && git add . && git commit -qm "search: rebuild job skeleton"
  echo "// wip" >> src/search.ts
  cd "$R" && shop_work
)
# r1-03 stays NOT LAUNCHED: no branch, no worktree.

NOW=$(date '+%Y-%m-%d %H:%M:%S')
cat > "$H/notes/returns/$(date +%F)-r1-01-checkout-retry-builder-return.md" <<EOF
---
title: Builder return — r1-01 checkout retry
type: builder-return
returned_at: $NOW
repo: shop
branch: r1/01-checkout-retry
packet: r1-01
---
## Shipped
- One retry on a declined card, behind the existing payment client.
## Deviations from the plan
- Retry waits 2s instead of 5s; 5s tripped the checkout timeout in tests.
## Unilateral decisions
- Only soft declines are retried; hard declines fail at once.
## Checks

| Case | Result | Retries |
|---|---|---|
| soft decline | approved | 1 |
| hard decline | rejected | 0 |

\`\`\`ts
const outcome = await retry(charge, { times: 1, waitMs: 2000 })
\`\`\`

## Open questions
- Should a retried payment send a second receipt email?
EOF

# A notes packet: written in the notes folder beside the returns (one flat folder for every repo), naming its repo.
# Free-form frontmatter, as a person writes it; the board reads repo, branch and worktree out of it.
cat > "$H/notes/returns/$(date +%F)-140000-shop-docs-search-builder.md" <<EOF
---
date: $(date +%F)
from: atlas (the daily hub)
repo: ~/code/shop (worktree ../shop-wt/r2-docs-search, the launch line makes it)
branch: r2/docs-search (new from main)
---
# Docs: multi-word search finds pages again

## Why
The docs search box returns nothing for queries with more than one word.
EOF

# ── hub "atlas": state file, task list, relay ───────────────────────────────────────────────
cat > "$H/notes/hub/state.txt" <<EOF
day: $(date +%F)
tick_job: 0,30 8-19 * * 1-5
last_rollup: $(date '+%H:00')
quiet: off
relay_file: none
pending_for_rollup: Pricing page copy is ready for a look ;; Two vendor invoices to approve
EOF
cat > "$H/notes/backlog.md" <<EOF
# Backlog
- t-101 | waiting | you | billing | due $(date +%F) | added $(date +%F) | Approve the refund policy wording Done when: wording merged
- t-102 | waiting | you | infra | due - | added $(date +%F) | Pick a region for the staging database
- t-103 | doing | atlas | shop | due - | added $(date +%F) | Run the r1 packets (checkout retry, search index, receipts)
- t-104 | handed-off | builder | shop | due - | added $(date +%F) | Search index rebuild (r1-02)
- t-105 | open | you | team | due $(date -v+2d +%F 2>/dev/null || date +%F) | added $(date +%F) | Write the release notes for 0.4
EOF
echo "status: drafted" > "$H/notes/hub/relay-$(date +%F)-0900.md"

# ── Claude session files, context files and transcripts (JSON, so Node writes them) ─────────
H="$H" R="$R" HUB="$HUB" P_ATLAS=$P_ATLAS P_API=$P_API P_DOCS=$P_DOCS P_SEARCH=$P_SEARCH P_LINT=$P_LINT node --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const { H, R } = process.env
const now = Date.now()
const iso = (minAgo) => new Date(now - minAgo * 60e3).toISOString()
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, "-")
const sessions = [
  { pid: +process.env.P_ATLAS, id: "a7f3c2e1-0000-4000-8000-000000000001", name: process.env.HUB, cwd: join(H, "notes"), status: "idle", pct: 41 },
  { pid: +process.env.P_API, id: "b2d4e6f8-0000-4000-8000-000000000002", name: "api rate limits", cwd: join(H, "code/api"), status: "waiting", waitingFor: "permission to run npm publish", pct: 63 },
  { pid: +process.env.P_DOCS, id: "c3e5a7b9-0000-4000-8000-000000000003", name: "docs site", cwd: join(H, "code/docs"), status: "busy", pct: 47 },
  { pid: +process.env.P_SEARCH, id: "d4f6b8c0-0000-4000-8000-000000000004", name: "shop r1-02 builder", cwd: join(H, "code/shop-wt/r1-02-search-index"), status: "busy", pct: 35 },
  { pid: +process.env.P_LINT, id: "e5a7c9d1-0000-4000-8000-000000000005", name: "lint cleanup", cwd: join(H, "code/shop"), status: "idle", pct: 12 },
]
const w = (p, s) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s) }
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n"
for (const s of sessions) {
  w(join(H, ".claude/sessions", `${s.pid}.json`), JSON.stringify({ pid: s.pid, sessionId: s.id, name: s.name, cwd: s.cwd, status: s.status, waitingFor: s.waitingFor, startedAt: now - 3 * 3600e3, statusUpdatedAt: now - 4 * 60e3 }))
  w(join(H, ".claude/.ctx", s.id), `${s.pct} ${s.pct} ${Math.floor(now / 1000)}\n`)
}

// A transcript builder: assistant calls with real-looking usage, tool calls and their results.
function transcript(sessionId, title, steps) {
  const rows = [{ type: "custom-title", customTitle: title, sessionId }]
  let n = 0, ctx = 0, t = steps.length + 5
  const tick = () => iso(t--)
  for (const st of steps) {
    if (st.user) { rows.push({ type: "user", timestamp: tick(), message: { role: "user", content: st.user } }); continue }
    if (st.compact) { rows.push({ type: "system", subtype: "compact_boundary", timestamp: tick() }); ctx = st.compact; continue }
    ctx += st.grow ?? 1500
    const id = `msg_${String(++n).padStart(4, "0")}`
    const content = []
    if (st.say) content.push({ type: "text", text: st.say })
    if (st.tool) content.push({ type: "tool_use", id: `toolu_${n}`, name: st.tool, input: st.input ?? {} })
    rows.push({ type: "assistant", timestamp: tick(), message: { id, role: "assistant", model: "claude-opus-4-1", content, usage: { input_tokens: 6, cache_read_input_tokens: Math.round(ctx * 0.9), cache_creation_input_tokens: Math.round(ctx * 0.1), output_tokens: st.out ?? 400 } } })
    if (st.tool) rows.push({ type: "user", timestamp: tick(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${n}`, content: "x".repeat((st.result ?? 1) * 4000) }] } })
  }
  return rows
}

// The docs-site session: the one the context screenshot shows. A big file read twice, a fat MCP result.
const docs = [{ grow: 41000, say: "Reading the docs site layout." }, { user: "The search box on the docs site returns nothing for multi-word queries. Find out why and fix it." }]
for (let i = 0; i < 30; i++) {
  const pick = [
    { tool: "Read", input: { file_path: join(H, "code/docs/src/search/index.ts") }, result: 3 },
    { tool: "Grep", input: { pattern: "tokenize" }, result: 1 },
    { tool: "Bash", input: { command: "npm test -- search" }, result: 2 },
    { tool: "Read", input: { file_path: join(H, "code/docs/content/reference.md") }, result: 5 },
    { tool: "mcp__browser__get_page_text", input: { url: "http://localhost:4321/search?q=rate+limits" }, result: 4 },
    { tool: "Edit", input: { file_path: join(H, "code/docs/src/search/tokenize.ts") }, result: 0.2 },
  ][i % 6]
  docs.push({ ...pick, grow: 600 + (pick.result ?? 1) * 400 })
  if (i % 6 === 5) docs.push({ user: ["Also keep quoted phrases together.", "Run the search tests again.", "Check the reference page too.", "Looks right. Ship it when tests pass."][(i / 6 | 0) % 4] })
}
docs.push({ tool: "Bash", input: { command: "npm run build && npm run check-links" }, result: 14, grow: 6000 })
docs.push({ say: "Multi-word queries now match all terms; quoted phrases stay together. Tests pass.", grow: 900 })
for (const s of sessions.filter((s) => s !== sessions[0])) {
  const rows = s.name === "docs site" ? transcript(s.id, "Fix docs site search", docs)
    : transcript(s.id, s.name, [{ grow: 30000, say: "Starting." }, { user: "Go." }, { tool: "Read", input: { file_path: "src/index.ts" }, result: 2 }, { tool: "Bash", input: { command: "npm test" }, result: 1 }])
  w(join(H, ".claude/projects", slug(s.cwd), `${s.id}.jsonl`), jsonl(rows))
}

// The hub "atlas": launched three background agents.
const atlas = sessions[0]
const tdir = join(H, ".claude/projects", slug(atlas.cwd))
const tpath = join(tdir, `${atlas.id}.jsonl`)
const sub = join(tdir, atlas.id, "subagents")
const agents = [
  { id: "ag1running0000000001", desc: "Audit shop checkout for double charges", done: false },
  { id: "ag2reported000000002", desc: "Summarize this week's support tickets", done: true, result: "Top issues: declined cards (41), slow search (17), missing receipts (9). Draft replies are in notes/support.md." },
  { id: "ag3unreported0000003", desc: "Compare staging database regions", done: true, result: [
    "eu-west is 30% cheaper than us-east for staging with similar latency from the CI runners. Recommend eu-west.",
    "", "## Regions compared", "", "The **monthly cost** is for one small instance with daily backups.",
    "", "| Region | Monthly | Latency |", "|---|---|---|", "| eu-west | $84 | 38ms |", "| us-east | $120 | 35ms |",
    "", "```sh", "createdb --region eu-west staging", "```",
  ].join("\n") },
]
const rows = transcript(atlas.id, "atlas — daily hub", [{ grow: 38000, say: "Morning tick: 2 items waiting on you, r1 packets running." }, { user: "Run today's checks." }])
let k = 0
const at = (m) => iso(m)
for (const a of agents) {
  k++
  rows.push({ type: "assistant", timestamp: at(90 - k * 10), message: { id: `msg_ag_${k}`, role: "assistant", model: "claude-opus-4-1", content: [{ type: "tool_use", id: `toolu_ag_${k}`, name: "Agent", input: { description: a.desc, prompt: a.desc, run_in_background: true } }], usage: { input_tokens: 6, cache_read_input_tokens: 70000 + k * 2000, cache_creation_input_tokens: 1000, output_tokens: 200 } } })
  rows.push({ type: "user", timestamp: at(89 - k * 10), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_ag_${k}`, content: "Async agent launched." }] }, toolUseResult: { agentId: a.id, description: a.desc, status: "async_launched" } })
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, `agent-${a.id}.meta.json`), JSON.stringify({ agentType: "general-purpose", description: a.desc, finished: a.done }))
  writeFileSync(join(sub, `agent-${a.id}.jsonl`), jsonl([
    { type: "user", message: { role: "user", content: a.desc } },
    ...(a.done ? [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: a.result }] } }] : []),
  ]))
}
// Agent 2 finished, the hub got the notification and reported it to you.
rows.push({ type: "user", timestamp: at(30), message: { role: "user", content: `<task-notification><task-id>${agents[1].id}</task-id><status>completed</status></task-notification>` } })
rows.push({ type: "assistant", timestamp: at(29), message: { id: "msg_rep_1", role: "assistant", model: "claude-opus-4-1", content: [{ type: "text", text: "Support summary is in: declined cards lead, then slow search." }], usage: { input_tokens: 6, cache_read_input_tokens: 80000, cache_creation_input_tokens: 500, output_tokens: 150 } } })
// The hub wrote the docs-search packet and printed its launch line in chat; the packet itself has no launch: line,
// so the builders board's y key finds the line here.
const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const docsPacket = join(H, "notes/returns", `${day}-140000-shop-docs-search-builder.md`)
rows.push({ type: "assistant", timestamp: at(4), message: { id: "msg_launch_1", role: "assistant", model: "claude-opus-4-1", content: [{ type: "text", text: `Packet written. Paste this in a new tab:\n\n\`\`\`\ncd ${join(H, "code/shop")} && git worktree add -b r2/docs-search ../shop-wt/r2-docs-search main && cd ../shop-wt/r2-docs-search && claude "/goal ${docsPacket}"\n\`\`\`` }], usage: { input_tokens: 6, cache_read_input_tokens: 81000, cache_creation_input_tokens: 400, output_tokens: 120 } } })
// Agent 3 finished after that (and after the launch line below); its notification arrived and the hub never said anything about it.
rows.push({ type: "user", timestamp: at(3), message: { role: "user", content: `<task-notification><task-id>${agents[2].id}</task-id><status>completed</status></task-notification>` } })
writeFileSync(tpath, jsonl(rows))
JS

# ── rexdeck config for the demo world ───────────────────────────────────────────────────────
cat > "$DEMO/config.json" <<EOF
{
  "defaultHub": "atlas",
  "files": { "followAlso": ["out"] },
  "builders": {
    "returns": ["$H/notes/returns"],
    "repos": ["$R"],
    "packets": ["$R/packets", "$H/notes/returns"],
    "scanRoot": "$H/code",
    "days": 14,
    "silentHours": 3,
    "every": 30
  },
  "hubs": {
    "atlas": {
      "label": "Atlas",
      "sessionMatch": "^$HUB$",
      "state": { "kind": "kv", "path": "$H/notes/hub/state.txt" },
      "tasks": { "kind": "pipe", "path": "$H/notes/backlog.md", "waitingStatuses": ["waiting"], "activeStatuses": ["doing", "handed-off"], "yourOwner": "you", "yourStatuses": ["open"] },
      "relays": { "dir": "$H/notes/hub", "glob": "relay-*.md" },
      "returns": ["$H/notes/returns"],
      "relayAt": [60, 90],
      "commands": { "s": { "label": "status", "send": "/hub status" }, "r": { "label": "relay", "send": "/hub relay" } }
    }
  }
}
EOF

DOCS_SESSION=c3e5a7b9-0000-4000-8000-000000000003
if [ -n "$on_stage" ]; then
  if [ -n "$live" ]; then claude_settings; chart_command; fi
  open_stage
  if [ -n "$show" ]; then show_stage; fi
  if [ -n "$login" ]; then
    echo "one step for you: go to the session \"$STAGE\" in Rex and follow what its pane says. It is Claude Code's own sign-in, for the demo alone."
    echo "then:                sh examples/demo.sh --stage --live"
    echo "to sign it out:      sh examples/demo.sh --stage --stop, then sh examples/demo.sh --logout"
    exit 0
  fi
  if [ -n "$live" ]; then
    echo "the live stage is set: session \"$STAGE\" in Rex, with the tabs work, files and boards (docs/recording.md has the shots)"
    echo
    echo "ask for something:   type it to the session in the tab work (docs/recording.md has requests to type)"
    echo "again, from the top: /clear there, then sh examples/demo.sh --play --reset"
    echo "close it:            sh examples/demo.sh --stage --stop"
    exit 0
  fi
  echo "the stage is set: session \"$STAGE\" in Rex, with the tabs files and boards (docs/recording.md has the shots)"
  echo
  if [ -z "$show" ]; then echo "go to it:            pick it in Rex's list of sessions, or --stage --show"; fi
  echo "write a few files:   play, in its shell pane (play --reset puts them back)"
  echo "close it:            sh examples/demo.sh --stage --stop"
  exit 0
fi

RUN="HOME=\"$H\" REXDECK_CONFIG=\"$DEMO/config.json\" node \"$CLI\""
echo "demo world ready in examples/demo (5 fake sessions running as sleep processes)"
echo
echo "view it:"
echo "  $RUN files \"$R\""
echo "  $RUN builders"
echo "  $RUN hub atlas"
echo "  $RUN context $DOCS_SESSION"
echo
echo "or in a Rex session laid out for pictures:  sh examples/demo.sh --stage"
echo "stop the fake sessions:  sh examples/demo.sh --stop"
