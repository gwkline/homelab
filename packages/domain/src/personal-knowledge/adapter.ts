import type { ChannelRanking } from "../knowledge-fusion.ts";

type Terms = ReadonlyMap<string, number>;

export interface ChunkBody {
  readonly text: string;
  readonly terms: Terms;
}

type ManualChange =
  | { readonly kind: "delete"; readonly recordId: string }
  | {
      readonly kind: "upsert";
      readonly recordId: string;
      readonly versionId: string;
      readonly content: string;
    };

export interface ManualRevision {
  readonly revision: string;
  readonly changes: readonly ManualChange[];
}

const termsOf = (text: string): Terms => {
  const terms = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    terms.set(word, (terms.get(word) ?? 0) + 1);
  }
  return terms;
};

const dot = (a: Terms, b: Terms): number => {
  let score = 0;
  for (const [word, count] of a) {
    score += count * (b.get(word) ?? 0);
  }
  return score;
};

const rank = (
  bodies: ReadonlyMap<string, ChunkBody>,
  score: (terms: Terms) => number
): string[] =>
  [...bodies]
    .map(([id, { terms }]) => ({ id, score: score(terms) }))
    .filter((candidate) => candidate.score > 0)
    .toSorted((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .map(({ id }) => id);

export const createManualAdapter = (vector: boolean) => {
  const calls = { embed: 0, list: 0, read: 0, search: 0 };
  const revisions: ManualRevision[] = [];
  let readFailure: { readonly recordId: string; readonly error: Error } | null =
    null;

  return {
    append: (revision: ManualRevision): void => {
      if (
        revision.revision === "" ||
        revisions.some((entry) => entry.revision === revision.revision) ||
        new Set(revision.changes.map(({ recordId }) => recordId)).size !==
          revision.changes.length
      ) {
        // slop: Fixture setup rejects invalid revisions synchronously.
        throw new Error("Invalid manual fixture revision");
      }
      revisions.push({
        changes: revision.changes.map((change) => ({ ...change })),
        revision: revision.revision,
      });
    },
    calls: () => ({ ...calls }),
    embed: (text: string): ChunkBody => {
      if (vector) {
        calls.embed += 1;
      }
      return { terms: termsOf(text), text };
    },
    failNextRead: (recordId: string, error: Error): void => {
      readFailure = { error, recordId };
    },
    list: (cursor: number) => {
      calls.list += 1;
      const advanced = cursor < revisions.length;
      const nextCursor = advanced ? cursor + 1 : cursor;
      // At the end of the fixture feed, replay the terminal checkpoint.
      const next = revisions[nextCursor - 1];
      return {
        hasMore: nextCursor < revisions.length,
        next: next && {
          changes: next.changes.map(({ kind, recordId }) => ({
            kind,
            recordId,
          })),
          cursor: nextCursor,
          revision: next.revision,
        },
      };
    },
    read: (cursor: number, recordId: string) => {
      calls.read += 1;
      if (readFailure?.recordId === recordId) {
        const { error } = readFailure;
        readFailure = null;
        // slop: The fixture injects an interruption before snapshot commit.
        throw error;
      }
      const change = revisions[cursor - 1]?.changes.find(
        (entry) => entry.recordId === recordId
      );
      if (change?.kind !== "upsert") {
        // slop: An inconsistent fixture aborts before snapshot commit.
        throw new Error("Manual fixture record not found");
      }
      return change;
    },
    search: (
      bodies: ReadonlyMap<string, ChunkBody>,
      query: string
    ): ChannelRanking[] => {
      calls.search += 1;
      const terms = termsOf(query);
      const rankings = [
        {
          candidates: rank(bodies, (body) => dot(terms, body)),
          channel: "lexical",
        },
      ];
      if (vector) {
        calls.embed += 1;
        const norm = dot(terms, terms);
        rankings.push({
          candidates: rank(bodies, (body) =>
            norm === 0
              ? 0
              : dot(terms, body) / Math.sqrt(norm * dot(body, body))
          ),
          channel: "vector",
        });
      }
      return rankings;
    },
  };
};
