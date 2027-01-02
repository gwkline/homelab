// The data conventions' contract: a reading keeps the last-known data
// through a transport failure and names its state honestly, and the
// shared banner renders the stale story — cached data plus why it is
// stale — instead of a blank page.
import { it } from "@effect/vitest";
import { Cause, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";
import { TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { Reading } from "../web/src/data/reading.ts";
import { readQuery, readStream } from "../web/src/data/reading.ts";
import { StaleBanner } from "../web/src/data/stale-banner.ts";

interface Envelope {
  readonly lastUpdatedAt: string | null;
  readonly status: "live" | "permission-denied" | "reconnecting";
}

const envelope = (
  status: Envelope["status"],
  lastUpdatedAt: string | null
): Envelope => ({ lastUpdatedAt, status });

const STAMP = "2026-12-09T10:00:00Z";

const failureWithPrevious = <A, E>(
  previous: A,
  why: E
): AsyncResult.Failure<A, E> =>
  AsyncResult.failure(Cause.fail(why), {
    previousSuccess: Option.some(AsyncResult.success(previous)),
  });

describe("readStream", () => {
  it("a live envelope reads live with its own timestamp", () => {
    const reading = readStream(AsyncResult.success(envelope("live", STAMP)));
    assert.equal(reading.state, "live");
    assert.equal(reading.asOf, STAMP);
    assert.isNotNull(reading.data);
  });

  it("a reconnecting envelope reads reconnecting — the fold says so", () => {
    const reading = readStream(
      AsyncResult.success(envelope("reconnecting", STAMP))
    );
    assert.equal(reading.state, "reconnecting");
  });

  it("a live value waiting on a dropped connection reads reconnecting", () => {
    const reading = readStream(
      AsyncResult.success(envelope("live", STAMP), { waiting: true })
    );
    assert.equal(reading.state, "reconnecting");
    assert.equal(reading.asOf, STAMP);
  });

  it("a permission refusal reads denied, carried in the data", () => {
    const reading = readStream(
      AsyncResult.success(envelope("permission-denied", STAMP))
    );
    assert.equal(reading.state, "denied");
    assert.isNotNull(reading.data);
  });

  it("a transport failure keeps the last-known data and reads down", () => {
    const reading = readStream<Envelope, string>(
      failureWithPrevious(envelope("live", STAMP), "the transport is down")
    );
    assert.equal(reading.state, "down");
    assert.isNotNull(reading.data);
    assert.equal(reading.asOf, STAMP);
  });

  it("a transport failure with nothing known reads down with no data", () => {
    const reading = readStream<Envelope, string>(
      AsyncResult.failure(Cause.fail("the transport is down"))
    );
    assert.equal(reading.state, "down");
    assert.isNull(reading.data);
    assert.isNull(reading.asOf);
  });

  it("nothing yet reads connecting", () => {
    assert.equal(readStream(AsyncResult.initial()).state, "connecting");
  });
});

describe("readQuery", () => {
  it("keeps the previous value on failure and reads down", () => {
    const reading = readQuery<number, string>(
      failureWithPrevious(42, "the transport is down")
    );
    assert.equal(reading.state, "down");
    assert.equal(reading.data, 42);
  });
});

// The banner, mounted the way a page mounts it: a down transport with
// cached data renders the stale story — what happened, what is shown,
// and how old it is.
const BannerProbe = (name: string, reading: Reading<unknown>, what: string) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name,
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(StaleBanner(h, reading, what)),
  });

describe("the stale banner", () => {
  it.effect(
    "renders cached data plus why it is stale when the transport is down",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          BannerProbe(
            "StaleProbe",
            {
              asOf: STAMP,
              data: envelope("live", STAMP),
              state: "down",
            },
            "machines"
          ),
          {}
        );
        const text = root.text();
        assert.include(text, "The server is unreachable.");
        assert.include(text, "showing the last known machines");
        assert.include(text, "as of");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("without data the banner says only what happened", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        BannerProbe(
          "EmptyProbe",
          { asOf: null, data: null, state: "down" },
          "machines"
        ),
        {}
      );
      const text = root.text();
      assert.include(text, "The server is unreachable.");
      assert.notInclude(text, "last known");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a live reading renders no banner at all", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        BannerProbe(
          "LiveProbe",
          {
            asOf: STAMP,
            data: envelope("live", STAMP),
            state: "live",
          },
          "machines"
        ),
        {}
      );
      const text = root.text();
      assert.notInclude(text ?? "", "unreachable");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
