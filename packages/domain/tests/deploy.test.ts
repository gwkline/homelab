import { it } from "@effect/vitest";
import { Arbitrary, Effect, Equal, Result, Schema } from "effect";
import { assert } from "vitest";

import { DeployRecord } from "../src/deploy.ts";

const decode = Schema.decodeUnknownResult(DeployRecord);
const encode = Schema.encodeSync(DeployRecord);

// Deployer passes this repo has run, one per shape the history has to show.
// The digests are the format the deployer pins, the timestamps and durations
// stand in for the Job's own creation and completion times, and the commits
// are full SHAs because that is what names the deployed tree.
const panelRelease = {
  commit: "8d3f2a1c9b7e4f6a0d5c3b1e9f8a7c6d5e4b3a2f",
  durationSeconds: 214,
  images: [
    "ghcr.io/gwkline/homelab/panel@sha256:b21409d7951ddcfd63a4b49083e4ef2cc35bc1437d071813bf82bfb238b00bca",
  ],
  outcome: "succeeded",
  startedAt: "2026-12-09T00:12:31Z",
} as const;

// A pass whose manifests applied but whose rollout did not finish in time.
const failedRollout = {
  commit: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
  durationSeconds: 150,
  images: [
    "ghcr.io/gwkline/homelab/knowledge@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b",
    "ghcr.io/gwkline/homelab/panel@sha256:b21409d7951ddcfd63a4b49083e4ef2cc35bc1437d071813bf82bfb238b00bca",
  ],
  outcome: "failed",
  startedAt: "2026-12-08T22:41:12Z",
} as const;

// The pass currently running: the source reports a start but no finish, so
// the record carries no duration at all.
const inFlight = {
  commit: "f0e1d2c3b4a5968778695a4b3c2d1e0f10111213",
  images: [],
  outcome: "running",
  startedAt: "2026-12-09T00:35:00Z",
} as const;

// An operator deleted the pass mid-run; it has a duration up to cancellation.
const cancelled = {
  commit: "0123456789abcdef0123456789abcdef01234567",
  durationSeconds: 47,
  images: [
    "ghcr.io/gwkline/homelab/factory/worker@sha256:873a7458c3c8ac8e32c7b796c10e1600b07b963d2aa000a72a2d97aaaa2d6315",
  ],
  outcome: "cancelled",
  startedAt: "2026-12-07T03:18:44Z",
} as const;

const samples = [panelRelease, failedRollout, cancelled];

it("decodes the deploy records the history shows", () => {
  for (const sample of [...samples, inFlight]) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.commit);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a running deploy has no duration, never zero", () => {
  const decoded = Result.getOrThrow(decode(inFlight));
  assert.isFalse("durationSeconds" in decoded);
});

it("a commit that is not a full lowercase SHA is rejected", () => {
  for (const commit of [
    "8d3f2a1",
    "8D3F2A1C9B7E4F6A0D5C3B1E9F8A7C6D5E4B3A2F",
    "8d3f2a1c9b7e4f6a0d5c3b1e9f8a7c6d5e4b3a2",
    "8d3f2a1c9b7e4f6a0d5c3b1e9f8a7c6d5e4b3a2f0",
    "8d3f2a1c9b7e4f6a0d5c3b1e9f8a7c6d5e4b3a2g",
  ]) {
    assert.isTrue(
      Result.isFailure(decode({ ...panelRelease, commit })),
      commit
    );
  }
});

it("an unknown outcome is rejected, never carried as a string", () => {
  for (const outcome of ["success", "partial", "done", "Succeeded"]) {
    assert.isTrue(
      Result.isFailure(decode({ ...panelRelease, outcome })),
      outcome
    );
  }
});

it("an impossible duration is an issue, never clamped", () => {
  for (const durationSeconds of [-1, 1.5]) {
    assert.isTrue(
      Result.isFailure(decode({ ...panelRelease, durationSeconds }))
    );
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panelRelease, commit: undefined },
    { ...panelRelease, images: undefined },
    { ...panelRelease, outcome: undefined },
    { ...panelRelease, startedAt: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("a deploy that rebuilt no image keeps an empty list", () => {
  const decoded = Result.getOrThrow(decode(inFlight));
  assert.deepEqual(decoded.images, []);
});

it("deploy records round-trip through decode and encode", () => {
  for (const sample of [...samples, inFlight]) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});

// The samples above pin the shapes the history actually shows; these
// properties cover the field combinations no fixture happens to include
// (every outcome, a duration present or absent, an empty image list).
// Generated objects carry a null prototype, so the properties use Effect's
// structural equality rather than a prototype-sensitive comparison.
const arbitrary = Arbitrary.schema(DeployRecord);

it.effect("a generated deploy record survives encode then decode", () =>
  Effect.gen(function* () {
    const checked = yield* Arbitrary.checkEffect(
      arbitrary,
      (record) => {
        const decoded = decode(encode(record));
        return Result.isSuccess(decoded)
          ? Equal.equals(Result.getOrThrow(decoded), record)
          : false;
      },
      { runs: 200, seed: "dm-24-encode-decode" }
    );
    if (checked._tag !== "Passed") {
      assert.fail(Arbitrary.formatCheckFailure(checked));
    }
  })
);

it.effect("a generated deploy record survives decode then encode", () =>
  Effect.gen(function* () {
    const checked = yield* Arbitrary.checkEffect(
      arbitrary,
      (record) => {
        const decoded = decode(record);
        return Result.isSuccess(decoded)
          ? Equal.equals(encode(Result.getOrThrow(decoded)), encode(record))
          : false;
      },
      { runs: 200, seed: "dm-24-decode-encode" }
    );
    if (checked._tag !== "Passed") {
      assert.fail(Arbitrary.formatCheckFailure(checked));
    }
  })
);
