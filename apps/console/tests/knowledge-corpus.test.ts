import { it } from "@effect/vitest";
import type { AuditEntry } from "@homelab/api/actions";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeKnowledgeCorpus } from "../server/src/knowledge/knowledge-corpus.ts";

const config = {
  apiBase: "https://knowledge.example.test",
  namespace: "personal",
  token: "synthetic-search-token",
};

it.effect("denies unlisted actors and never sends an unaudited sync", () =>
  Effect.gen(function* () {
    const entries: AuditEntry[] = [];
    const corpus = makeKnowledgeCorpus(
      config,
      new Set(["operator"]),
      (entry) =>
        Effect.sync(() => entries.push(entry)).pipe(
          Effect.andThen(Effect.fail("audit unavailable"))
        ),
      () => Promise.reject(new Error("must not send request"))
    );
    expect(yield* corpus.sync("repo", "viewer")).toEqual({ _tag: "denied" });
    expect(entries).toEqual([]);
    expect(yield* corpus.sync("repo", "operator")).toEqual({
      _tag: "unavailable",
    });
    expect(entries).toMatchObject([
      {
        actor: "operator",
        phase: "requested",
        target: { name: "repo", namespace: "personal" },
      },
    ]);
  })
);

it.effect(
  "audits an uncertain response without claiming a sync succeeded",
  () =>
    Effect.gen(function* () {
      const entries: AuditEntry[] = [];
      const corpus = makeKnowledgeCorpus(
        config,
        new Set(["operator"]),
        (entry) =>
          Effect.sync(() => {
            entries.push(entry);
          }),
        (url, init) => {
          expect(url).toBe(
            "https://knowledge.example.test/v1/sources/repo/sync"
          );
          expect(init.method).toBe("POST");
          expect(entries).toHaveLength(1);
          return Promise.resolve(Response.json({}, { status: 202 }));
        }
      );
      expect(yield* corpus.sync("repo", "operator")).toEqual({
        _tag: "unknownOutcome",
      });
      expect(entries.map((entry) => entry.phase)).toEqual([
        "requested",
        "unknown",
      ]);
      expect(entries[1]?.id).toBe(entries[0]?.id);
    })
);
