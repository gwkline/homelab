import type { PreparedChunk } from "../knowledge-chunk/index.ts";
import type { ChunkBody } from "./adapter.ts";

export type IndexedChunk = Omit<PreparedChunk, "text"> & {
  readonly revision: string;
};

export interface Snapshot {
  readonly bodies: ReadonlyMap<string, ChunkBody>;
  readonly chunks: ReadonlyMap<string, readonly IndexedChunk[]>;
  readonly cursor: number;
  readonly lastVerifiedSyncAt: number | null;
  readonly revision: string | null;
}

export const createPersonalStore = () => {
  const calls = { clear: 0, commit: 0, read: 0 };
  let snapshot: Snapshot | null = null;
  return {
    calls: () => ({ ...calls }),
    clear: (): void => {
      calls.clear += 1;
      snapshot = null;
    },
    commit: (next: Snapshot): void => {
      calls.commit += 1;
      snapshot = next;
    },
    read: (): Snapshot | null => {
      calls.read += 1;
      return snapshot;
    },
  };
};
