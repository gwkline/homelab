/** Live search keeps at most this many chunks from one document in the fused list. */
export const MAX_CHUNKS_PER_DOCUMENT = 2;

/** Cosine similarity floor for the live vector channel; matches the eval harness. */
export const VECTOR_SIMILARITY_FLOOR = 0.2;

export const diversifyByDocument = <T>(
  ranked: readonly T[],
  documentIdOf: (item: T) => string,
  limit: number,
  maxPerDocument: number = MAX_CHUNKS_PER_DOCUMENT
): T[] => {
  const taken = new Map<string, number>();
  const kept: T[] = [];
  for (const item of ranked) {
    if (kept.length >= limit) {
      break;
    }
    const documentId = documentIdOf(item);
    const count = taken.get(documentId) ?? 0;
    if (count >= maxPerDocument) {
      continue;
    }
    taken.set(documentId, count + 1);
    kept.push(item);
  }
  return kept;
};
