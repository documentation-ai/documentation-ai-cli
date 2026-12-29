/**
 * Small collection helpers shared across the link check scan.
 */

/** Append `values` to `map[key]`, creating an owned array if absent. */
export function appendTo<K, V>(map: Map<K, V[]>, key: K, values: readonly V[]): void {
  const existing = map.get(key);
  if (existing) existing.push(...values);
  else map.set(key, [...values]);
}

/** Merge every entry of `from` into `into`. */
export function mergeInto<K, V>(into: Map<K, V[]>, from: ReadonlyMap<K, readonly V[]>): void {
  for (const [key, values] of from) appendTo(into, key, values);
}
