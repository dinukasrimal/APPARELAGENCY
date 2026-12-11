/**
 * Index a list by a key, keeping every item that shares the key.
 *
 * Use this instead of filtering a whole list once per parent row. Filtering is
 * parents x children comparisons, which on a phone is what made screens freeze
 * when an agency had thousands of order lines. Grouping once is a single pass.
 */
export function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
