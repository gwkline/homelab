// The Live envelope's own contract: the three-status vocabulary, the
// honest empty state, and round-trips through the schema it builds.
import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Live, WatchStatus } from "../src/live.ts";

const Row = Schema.Struct({ name: Schema.String });
const Envelope = Live(Row);

const decode = Schema.decodeUnknownResult(Envelope);
const decodeStatus = Schema.decodeUnknownResult(WatchStatus);

it("a live envelope with rows round-trips", () => {
  const value = {
    lastUpdatedAt: "2026-12-09T00:00:00Z",
    rows: [{ name: "server" }],
    since: "2026-12-09T00:00:00Z",
    status: "live",
  };
  assert.deepEqual(Result.getOrThrow(decode(value)), value);
});

it("a null pair is the honest never-lived state, not a zero date", () => {
  const value = {
    lastUpdatedAt: null,
    rows: [],
    since: null,
    status: "reconnecting",
  };
  assert.deepEqual(Result.getOrThrow(decode(value)), value);
});

it("the status vocabulary is closed: an unknown status fails to decode", () => {
  // The literal union cannot type an invalid member, so the invalid
  // value enters as the unknown JSON would.
  const paused: unknown = "paused";
  assert.isTrue(Result.isFailure(decodeStatus(paused)));
});
