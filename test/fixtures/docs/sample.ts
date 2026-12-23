// A small file for the files view: code is shown with line numbers.
export type Item = { name: string; cost: number }

export function total(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.cost, 0)
}
