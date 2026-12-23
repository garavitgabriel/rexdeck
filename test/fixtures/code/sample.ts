/*
 * A receipt, priced.

 * The empty line above is part of this comment.
 */
import { join } from "node:path"

// Prices are in cents.
const TAX = 0.19
const HEX = 0xff_00, BIG = 10n

export type Item = { name: string; cents: number; default?: boolean }

export function receipt(items: Item[], dir = '/tmp'): string {
	const total = items.reduce((sum, item) => sum + item.cents, 0) / 100
	const ticks = "a `b` c".match(/`([^`/]+)`/g) ?? []
	const type = items[0]?.default ? "it's" : "a \"quoted\" one"
	return `${join(dir, `${type}.txt`)}
  total: ${total.toFixed(2)} // not a comment
  ${ticks.map((t) => ({ t })).length} ticks, ${HEX} and ${BIG}
`
}

export const after = TAX
