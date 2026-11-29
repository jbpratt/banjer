export const median = (xs: readonly number[]): number => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2
}

export const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)

/** The most common key, first seen wins a tie. */
export function mode<T>(xs: readonly T[]): T | undefined {
  const counts = new Map<T, number>()
  let best: T | undefined
  let bestN = 0
  for (const x of xs) {
    const n = (counts.get(x) ?? 0) + 1
    counts.set(x, n)
    if (n > bestN) {
      best = x
      bestN = n
    }
  }
  return best
}

/** The most common number; a tie goes to the larger. */
export function commonest(xs: readonly number[]): number | undefined {
  const counts = new Map<number, number>()
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
  let best: number | undefined
  let bestN = 0
  for (const [x, c] of counts) if (c > bestN || (c === bestN && best !== undefined && x > best)) (best = x), (bestN = c)
  return best
}

/** Group sorted values: a new group starts when the gap to the previous value exceeds `gap`. */
export function chain<T>(items: readonly T[], key: (t: T) => number, gap: number): T[][] {
  const sorted = [...items].sort((a, b) => key(a) - key(b))
  const groups: T[][] = []
  let last = -Infinity
  for (const it of sorted) {
    const k = key(it)
    const g = groups[groups.length - 1]
    if (g && k - last <= gap) g.push(it)
    else groups.push([it])
    last = k
  }
  return groups
}

export const round2 = (x: number): number => Math.round(x * 100) / 100

export const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol
