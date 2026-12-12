const DEFAULT_PAGE_SIZE = 1000;

export const fetchAllSupabaseRows = async <T>(
  createQuery: () => any,
  pageSize = DEFAULT_PAGE_SIZE
): Promise<T[]> => {
  const rows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await createQuery().range(from, to);

    if (error) {
      throw error;
    }

    const page = data || [];
    rows.push(...page);

    if (page.length < pageSize) {
      break;
    }

    from += pageSize;
  }

  return rows;
};

export const chunkArray = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
};

// Fetch rows matching a list of ids without building an over-long URL.
// `.in('col', ids)` puts every id in the request address; a few hundred UUIDs
// pushes it past the server's limit and the request fails outright. This
// splits the ids into batches (and pages each batch), then joins the results.
export const fetchAllRowsByIds = async <T>(
  ids: string[],
  createQuery: (idsChunk: string[]) => any,
  chunkSize = 150
): Promise<T[]> => {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const rows: T[] = [];
  for (const idsChunk of chunkArray(unique, chunkSize)) {
    rows.push(...(await fetchAllSupabaseRows<T>(() => createQuery(idsChunk))));
  }
  return rows;
};
