import { Effect } from "effect";

import { chunkDocumentVersion } from "../knowledge-chunk/index.ts";
import { createManualAdapter } from "./adapter.ts";
import type { ChunkBody } from "./adapter.ts";
import { findHits } from "./hits.ts";
import type { Hit } from "./hits.ts";
import { eligible } from "./scope.ts";
import type { PersonalSource } from "./scope.ts";
import { createPersonalStore } from "./store.ts";
import type { Snapshot } from "./store.ts";

interface PersonalIndexOptions extends PersonalSource {
  readonly logger: {
    readonly info: (message: string, fields: LogFields) => void;
    readonly warn: (message: string, fields: LogFields) => void;
  };
  readonly now: () => number;
  readonly staleThresholdMs: number;
  readonly vector?: boolean;
}

type LogFields = Record<string, string | number | null>;

interface SyncResult {
  readonly cursor: number | null;
  readonly revision: string | null;
  readonly status: "committed" | "verified" | "unavailable";
}

interface SearchResult {
  readonly hits: readonly Hit[];
  readonly lagMs: number | null;
  readonly lastVerifiedSyncAt: string | null;
  readonly status: "empty" | "fresh" | "stale" | "unavailable";
}

const unavailable = (): SearchResult => ({
  hits: [],
  lagMs: null,
  lastVerifiedSyncAt: null,
  status: "unavailable",
});

const syncResult = (
  status: SyncResult["status"],
  snapshot: Snapshot | null
): SyncResult => ({
  cursor: snapshot?.cursor ?? null,
  revision: snapshot?.revision ?? null,
  status,
});

// Only active record versions keep a content body alive.
const retainBodies = (
  chunks: Snapshot["chunks"],
  bodies: Snapshot["bodies"]
): Snapshot["bodies"] => {
  const active = new Map<string, ChunkBody>();
  for (const record of chunks.values()) {
    for (const { contentHash } of record) {
      const body = bodies.get(contentHash);
      if (body !== undefined) {
        active.set(contentHash, body);
      }
    }
  }
  return active;
};

type Adapter = ReturnType<typeof createManualAdapter>;
type Revision = NonNullable<ReturnType<Adapter["list"]>["next"]>;

const applyRevision = (
  adapter: Adapter,
  before: Pick<Snapshot, "bodies" | "chunks">,
  next: Revision
): Pick<Snapshot, "bodies" | "chunks"> => {
  const chunks = new Map(before.chunks);
  const bodies = new Map(before.bodies);
  for (const { kind, recordId } of next.changes) {
    if (kind === "delete") {
      chunks.delete(recordId);
      continue;
    }
    const { content, versionId } = adapter.read(next.cursor, recordId);
    // slop: The in-memory fixture prepares each revision synchronously before committing.
    const prepared = Effect.runSync(
      chunkDocumentVersion({
        content,
        documentId: recordId,
        namespace: "personal-manual",
        versionId,
      })
    );
    chunks.set(
      recordId,
      prepared.map(({ text, ...chunk }) => {
        if (!bodies.has(chunk.contentHash)) {
          bodies.set(chunk.contentHash, adapter.embed(text));
        }
        return { ...chunk, revision: next.revision };
      })
    );
  }
  return { bodies: retainBodies(chunks, bodies), chunks };
};

const emptySnapshot: Snapshot = {
  bodies: new Map(),
  chunks: new Map(),
  cursor: 0,
  lastVerifiedSyncAt: null,
  revision: null,
};

const nextSnapshot = (
  adapter: Adapter,
  before: Snapshot,
  verifiedAt: number
) => {
  const { hasMore, next } = adapter.list(before.cursor);
  if (
    next === undefined ||
    (next.cursor === before.cursor && next.revision === before.revision)
  ) {
    return {
      after: { ...before, lastVerifiedSyncAt: verifiedAt },
      hasMore,
      status: "verified",
    } as const;
  }
  return {
    after: {
      ...applyRevision(adapter, before, next),
      cursor: next.cursor,
      lastVerifiedSyncAt: hasMore ? before.lastVerifiedSyncAt : verifiedAt,
      revision: next.revision,
    },
    hasMore,
    status: "committed",
  } as const;
};

const verificationLag = (currentTime: number, verifiedAt: number | null) =>
  verifiedAt === null || currentTime < verifiedAt
    ? null
    : currentTime - verifiedAt;

// The binding and the fixture controls belong to the trusted test setup.
// Requests cannot select an adapter or a partition to probe.
export const createSyntheticPersonalIndex = (options: PersonalIndexOptions) => {
  const { logger, now, ownerId, sourceId, staleThresholdMs } = options;
  if (!Number.isFinite(staleThresholdMs) || staleThresholdMs < 0) {
    // slop: Constructor rejects an invalid trusted fixture configuration.
    throw new Error("Invalid personal freshness threshold");
  }
  const source = { ownerId, sourceId };
  const adapter = createManualAdapter(options.vector ?? false);
  const store = createPersonalStore();
  let revoked = false;
  let outOfDate = false;
  const canAccess = (input: unknown): boolean =>
    !revoked && eligible(input, source);

  const sync = (input: unknown): SyncResult => {
    if (!canAccess(input)) {
      return syncResult("unavailable", null);
    }
    const verifiedAt = now();
    if (revoked) {
      return syncResult("unavailable", null);
    }
    const previous = store.read();
    const before = previous ?? emptySnapshot;
    let prepared: ReturnType<typeof nextSnapshot>;
    // slop: Adapter failures preserve the previous committed snapshot.
    try {
      prepared = nextSnapshot(adapter, before, verifiedAt);
    } catch {
      outOfDate = true;
      logger.warn("personal.sync", { status: "unavailable" });
      return syncResult("unavailable", previous);
    }
    const { after, hasMore, status } = prepared;
    outOfDate = hasMore;
    store.commit(after);
    logger.info("personal.sync", { chunks: after.bodies.size, status });
    return syncResult(status, after);
  };

  const search = (input: unknown, query: string): SearchResult => {
    if (!canAccess(input)) {
      return unavailable();
    }
    const currentTime = now();
    if (revoked) {
      return unavailable();
    }
    const snapshot = store.read();
    if (snapshot === null) {
      return unavailable();
    }
    const verifiedAt = snapshot.lastVerifiedSyncAt;
    const lagMs = verificationLag(currentTime, verifiedAt);
    const stale = outOfDate || lagMs === null || lagMs > staleThresholdMs;
    const verifiedStatus = snapshot.bodies.size === 0 ? "empty" : "fresh";
    const status = stale ? "stale" : verifiedStatus;
    const hits = findHits(adapter, snapshot, sourceId, query);
    logger.info("personal.search", { hits: hits.length, lagMs, status });
    return {
      hits,
      lagMs,
      lastVerifiedSyncAt:
        verifiedAt === null ? null : new Date(verifiedAt).toISOString(),
      status,
    };
  };

  return {
    fixture: {
      append: adapter.append,
      calls: () => ({ adapter: adapter.calls(), store: store.calls() }),
      failNextRead: adapter.failNextRead,
    },
    revoke: (input: unknown): boolean => {
      if (!canAccess(input)) {
        return false;
      }
      revoked = true;
      store.clear();
      logger.info("personal.revoke", { status: "unavailable" });
      return true;
    },
    search,
    sync,
  };
};
