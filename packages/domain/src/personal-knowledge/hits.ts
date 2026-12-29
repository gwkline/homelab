import { Effect } from "effect";

import { fuseReciprocalRank } from "../knowledge-fusion.ts";
import type { createManualAdapter } from "./adapter.ts";
import type { IndexedChunk, Snapshot } from "./store.ts";

type Adapter = ReturnType<typeof createManualAdapter>;

export interface Hit {
  readonly citation: Pick<
    IndexedChunk,
    | "anchors"
    | "chunkId"
    | "endLine"
    | "endOffset"
    | "revision"
    | "startLine"
    | "startOffset"
    | "versionId"
  > & { readonly sourceId: string; readonly recordId: string };
  readonly score: number;
  readonly text: string;
}

const toCitation = (sourceId: string, chunk: IndexedChunk): Hit["citation"] => {
  const {
    anchors,
    chunkId,
    documentId,
    endLine,
    endOffset,
    revision,
    startLine,
    startOffset,
    versionId,
  } = chunk;
  return {
    anchors: anchors.map((anchor) => ({ ...anchor })),
    chunkId,
    endLine,
    endOffset,
    recordId: documentId,
    revision,
    sourceId,
    startLine,
    startOffset,
    versionId,
  };
};

export const findHits = (
  adapter: Adapter,
  snapshot: Snapshot,
  sourceId: string,
  query: string
): Hit[] => {
  if (snapshot.bodies.size === 0 || query.trim() === "") {
    return [];
  }
  // slop: The synthetic in-memory ranking is evaluated synchronously without services.
  const fused = Effect.runSync(
    fuseReciprocalRank(adapter.search(snapshot.bodies, query))
  );
  const references = new Map<string, IndexedChunk[]>();
  for (const chunks of snapshot.chunks.values()) {
    for (const chunk of chunks) {
      const refs = references.get(chunk.contentHash) ?? [];
      refs.push(chunk);
      references.set(chunk.contentHash, refs);
    }
  }
  const hits: Hit[] = [];
  for (const { chunkId: hash, score } of fused) {
    const body = snapshot.bodies.get(hash);
    if (body !== undefined) {
      for (const chunk of references.get(hash) ?? []) {
        hits.push({
          citation: toCitation(sourceId, chunk),
          score,
          text: body.text,
        });
      }
    }
  }
  return hits;
};
