import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { chunkDocumentVersion } from "../../src/chunk/index.ts";
import { createSyntheticPersonalIndex } from "../../src/personal/index.ts";
import { createJsonLogger } from "../../src/shared/log.ts";

const ownerId = "fixture-owner";
const sourceId = "fixture-notes";
const binding = { ownerId, sourceId };
const access = { ...binding, scope: "manual" };
const unavailable = {
  hits: [],
  lagMs: null,
  lastVerifiedSyncAt: null,
  status: "unavailable",
};
const deniedSync = { cursor: null, revision: null, status: "unavailable" };
const startTime = Date.parse("2026-12-20T00:00:00Z");
const initialTime = "2026-12-20T00:00:00.000Z";
const staleThresholdMs = 1000;

const setup = (source = binding, vector = false) => {
  const log: string[] = [];
  let now = startTime;
  const index = createSyntheticPersonalIndex({
    ...source,
    logger: createJsonLogger((line) => log.push(line)),
    now: () => now,
    staleThresholdMs,
    vector,
  });
  return {
    index,
    log,
    tick: (ms: number) => {
      now += ms;
    },
  };
};

const note = (recordId: string, versionId: string, content: string) =>
  ({ content, kind: "upsert", recordId, versionId }) as const;

it("rejects every unapproved or ambiguous scope and wrong binding before I/O", () => {
  const { index, log } = setup(undefined, true);
  const sentinel = "fixture-private-untrusted";
  index.fixture.append({
    changes: [note("a", "v1", sentinel)],
    revision: "first",
  });
  const denied = [
    ...[
      undefined,
      null,
      "",
      "legacy",
      "mixed",
      "mail",
      "shared",
      " manual ",
      { marker: "manual", sentinel },
      ["manual"],
    ].map((scope) => ({ ...access, scope })),
    ...[
      undefined,
      null,
      "",
      " ",
      " fixture-owner ",
      "other-owner",
      ["fixture-owner"],
    ].map((claimedOwner) => ({ ...access, ownerId: claimedOwner })),
    ...[undefined, null, "", " ", " fixture-notes ", "other-source"].map(
      (claimedSource) => ({ ...access, sourceId: claimedSource })
    ),
    { ownerId, sourceId },
    Object.create(access),
    [access],
    null,
    undefined,
  ];
  for (const request of denied) {
    expect(index.sync(request)).toEqual(deniedSync);
    expect(index.search(request, sentinel)).toEqual(unavailable);
    expect(index.revoke(request)).toBe(false);
  }
  expect(index.fixture.calls()).toEqual({
    adapter: { embed: 0, list: 0, read: 0, search: 0 },
    store: { clear: 0, commit: 0, read: 0 },
  });
  expect(log).toEqual([]);
  expect(index.sync(access)).toEqual({
    cursor: 1,
    revision: "first",
    status: "committed",
  });
});

it("isolates matching record IDs and purges a revoked source before further I/O", () => {
  const { index } = setup();
  const otherAccess = { ...access, ownerId: "fixture-other-owner" };
  const { index: other } = setup(otherAccess);
  const separateSource = { ...access, sourceId: "fixture-other-source" };
  const { index: separate } = setup(separateSource);
  index.fixture.append({
    changes: [note("same", "v1", "orchard pear")],
    revision: "r1",
  });
  other.fixture.append({
    changes: [note("same", "v1", "orchard apple")],
    revision: "r1",
  });
  separate.fixture.append({
    changes: [note("same", "v1", "orchard plum")],
    revision: "r1",
  });
  index.sync(access);
  other.sync(otherAccess);
  separate.sync(separateSource);
  expect(index.search(otherAccess, "orchard")).toEqual(unavailable);
  expect(index.search(separateSource, "orchard")).toEqual(unavailable);
  expect(index.search(access, "orchard").hits.map(({ text }) => text)).toEqual([
    "orchard pear",
  ]);
  expect(index.revoke(access)).toBe(true);
  const afterRevoke = index.fixture.calls();
  expect(afterRevoke.store.clear).toBe(1);
  expect(index.search(access, "pear")).toEqual(unavailable);
  expect(index.sync(access)).toEqual(deniedSync);
  expect(index.revoke(access)).toBe(false);
  expect(index.fixture.calls()).toEqual(afterRevoke);
  expect(
    other.search(otherAccess, "orchard").hits.map(({ text }) => text)
  ).toEqual(["orchard apple"]);
  expect(
    separate.search(separateSource, "orchard").hits.map(({ text }) => text)
  ).toEqual(["orchard plum"]);
});

it("commits cursor and revision together through interruption, retry, replay and delete", () => {
  const { index, log, tick } = setup(undefined, true);
  const previous = "fixtureprevious";
  const replacement = "fixturereplacement";
  const sentinel = "fixture-private-query";
  const error = "fixture-private-failure";
  index.fixture.append({
    changes: [note("a", "v1", previous)],
    revision: "r1",
  });
  expect(index.sync(access)).toEqual({
    cursor: 1,
    revision: "r1",
    status: "committed",
  });
  tick(25);
  index.fixture.append({
    changes: [note("a", "v2", replacement), note("b", "v1", "fixturesecond")],
    revision: "r2",
  });
  index.fixture.failNextRead("b", new Error(error));
  const before = index.fixture.calls();
  expect(index.sync(access)).toEqual({
    cursor: 1,
    revision: "r1",
    status: "unavailable",
  });
  const interrupted = index.fixture.calls();
  expect(interrupted.adapter.embed).toBe(before.adapter.embed + 1);
  expect(interrupted.store.commit).toBe(before.store.commit);
  expect(index.search(access, replacement).hits).toEqual([]);
  expect(index.search(access, previous)).toMatchObject({
    hits: [{ citation: { recordId: "a", revision: "r1", versionId: "v1" } }],
    lagMs: 25,
    lastVerifiedSyncAt: initialTime,
    status: "stale",
  });
  expect(index.sync(access)).toEqual({
    cursor: 2,
    revision: "r2",
    status: "committed",
  });
  const beforeReplay = index.fixture.calls();
  expect(index.sync(access)).toEqual({
    cursor: 2,
    revision: "r2",
    status: "verified",
  });
  const afterReplay = index.fixture.calls();
  expect(afterReplay.adapter.read).toBe(beforeReplay.adapter.read);
  expect(afterReplay.adapter.embed).toBe(beforeReplay.adapter.embed);
  expect(index.search(access, previous).hits).toEqual([]);
  const current = index.search(access, replacement);
  expect(current.hits).toHaveLength(1);
  expect(current.hits[0]?.citation).toMatchObject({
    revision: "r2",
    versionId: "v2",
  });
  expect(current.status).toBe("fresh");
  index.fixture.append({
    changes: [{ kind: "delete", recordId: "a" }],
    revision: "r3",
  });
  expect(index.sync(access)).toEqual({
    cursor: 3,
    revision: "r3",
    status: "committed",
  });
  expect(index.search(access, replacement).hits).toEqual([]);
  expect(index.search(access, "fixturesecond").hits).toHaveLength(1);
  index.search(access, sentinel);
  expect(log.join("")).toContain('"msg":"personal.sync"');
  expect(log.join("")).toContain('"msg":"personal.search"');
  for (const privateValue of [previous, replacement, sentinel, error]) {
    expect(log.join("")).not.toContain(privateValue);
  }
});

it("shares duplicate content without replacing per-record or per-version citations", () => {
  const { index } = setup(undefined, true);
  const content = "  synthetic workshop\nreservation  ";
  index.fixture.append({
    changes: [note("a", "v1", content), note("b", "v9", content)],
    revision: "r1",
  });
  index.sync(access);
  expect(index.fixture.calls().adapter.embed).toBe(1);
  index.fixture.append({ changes: [note("a", "v2", content)], revision: "r2" });
  index.sync(access);
  expect(index.fixture.calls().adapter.embed).toBe(1);
  const { hits } = index.search(access, "workshop");
  const [prepared] = Effect.runSync(
    chunkDocumentVersion({
      content,
      documentId: "a",
      namespace: "personal-manual",
      versionId: "v2",
    })
  );
  expect(hits).toHaveLength(2);
  expect(hits[0]).toEqual({
    citation: {
      anchors: [{ type: "offset", start: 2, end: 32 }],
      chunkId: prepared?.chunkId,
      endLine: 2,
      endOffset: 32,
      recordId: "a",
      revision: "r2",
      sourceId,
      startLine: 1,
      startOffset: 2,
      versionId: "v2",
    },
    score: 2 / 61,
    text: "synthetic workshop\nreservation",
  });
  expect(hits[1]?.citation).toMatchObject({
    recordId: "b",
    revision: "r1",
    versionId: "v9",
  });
  expect(hits[1]?.citation.chunkId).not.toBe(hits[0]?.citation.chunkId);
});

it("separates unknown, verified empty, outstanding revisions and time-based staleness", () => {
  const { index, tick } = setup();
  expect(index.search(access, "fixture")).toEqual(unavailable);
  expect(index.sync(access)).toEqual({
    cursor: 0,
    revision: null,
    status: "verified",
  });
  expect(index.search(access, "fixture")).toEqual({
    hits: [],
    lagMs: 0,
    lastVerifiedSyncAt: initialTime,
    status: "empty",
  });
  tick(staleThresholdMs);
  expect(index.search(access, "fixture").status).toBe("empty");
  tick(1);
  expect(index.search(access, "fixture")).toEqual({
    hits: [],
    lagMs: staleThresholdMs + 1,
    lastVerifiedSyncAt: initialTime,
    status: "stale",
  });
  index.sync(access);
  expect(index.search(access, "fixture").status).toBe("empty");
  index.fixture.append({
    changes: [note("a", "v1", "fixture synthetic")],
    revision: "r1",
  });
  index.fixture.append({
    changes: [note("b", "v1", "fixture second")],
    revision: "r2",
  });
  index.sync(access);
  expect(index.search(access, "fixture")).toMatchObject({
    lagMs: 0,
    status: "stale",
  });
  index.sync(access);
  expect(index.search(access, "unmatched")).toMatchObject({
    hits: [],
    status: "fresh",
  });
  expect(index.search(access, " ").hits).toEqual([]);
});

it("treats a verification in the future as stale with unknown lag", () => {
  const { index, tick } = setup();
  index.fixture.append({
    changes: [note("a", "v1", "fixture synthetic")],
    revision: "r1",
  });
  index.sync(access);
  expect(index.search(access, "fixture").status).toBe("fresh");
  tick(-1);
  expect(index.search(access, "fixture")).toMatchObject({
    lagMs: null,
    lastVerifiedSyncAt: initialTime,
    status: "stale",
  });
});

it("reports the first failed revision as unavailable without a verified snapshot", () => {
  const { index } = setup();
  index.fixture.append({
    changes: [note("a", "v1", "synthetic note")],
    revision: "r1",
  });
  index.fixture.failNextRead("a", new Error("synthetic interruption"));
  expect(index.sync(access)).toEqual(deniedSync);
  expect(index.search(access, "synthetic")).toEqual(unavailable);
  expect(index.fixture.calls().store.commit).toBe(0);
});
