// The EventList and Timeline contract: a real ordered list of the caller's
// events in exactly the caller's order (the primitive never sorts), the
// shared status word beside every reason, the caller's already-formatted
// time, a kind word alone when a reason is absent, and a named truncation
// line in both shapes. Assertions run INSIDE the Effect scope: a root read
// after Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { EventListOptions, TimelineEvent } from "../src/timeline/index.ts";
import { EventList, Timeline } from "../src/timeline/index.ts";

// One time is out of sequence on purpose: a primitive that sorted would
// reorder these rows, and the order test would catch it.
const events: readonly TimelineEvent[] = [
  { kind: "danger", reason: "Pod web-01 was evicted.", time: "14:02" },
  { kind: "ok", reason: "Deployment api-7f9c rolled out.", time: "13:47" },
  { kind: "warn", time: "13:12" },
  { kind: "info", reason: "Factory run 412 finished.", time: "11:58" },
];

const more = "+ 12 earlier events";

const options: EventListOptions = {
  events,
  label: "Recent events",
  more,
};

const EventListProbe = (opts: EventListOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "EventListProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(EventList(h, opts)),
  });

const TimelineProbe = (opts: EventListOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "TimelineProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(Timeline(h, opts)),
  });

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const eventTexts = (root: { readonly container: TestHost.TestElement }) =>
  Locator.all(root.container, Locator.className("event")).map(Locator.textOf);

describe("the EventList", () => {
  it.effect("is a real ordered list in exactly the caller's order", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(EventListProbe(options), {});
        const list = root.get(Locator.tag("ol"));
        assert.equal(list.attrs?.["aria-label"], "Recent events");
        assert.equal(
          Locator.all(root.container, Locator.className("event")).length,
          events.length
        );
        const reasons = Locator.all(
          root.container,
          Locator.className("event-reason")
        ).map(Locator.textOf);
        assert.deepEqual(reasons, [
          "Pod web-01 was evicted.",
          "Deployment api-7f9c rolled out.",
          "Factory run 412 finished.",
        ]);
      })
    )
  );

  it.effect("spells each event's kind word beside its reason and time", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(EventListProbe(options), {});
        const texts = eventTexts(root);
        for (const [index, event] of events.entries()) {
          const text = texts[index] ?? "";
          assert.include(text, event.kind);
          assert.include(text, event.time);
          if (event.reason !== undefined) {
            assert.include(text, event.reason);
          }
        }
      })
    )
  );

  it.effect(
    "keeps the kind word and opens no reason line when the reason is absent",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* TestHost.mount(EventListProbe(options), {});
          const item = root.get(
            Locator.and(Locator.tag("li"), Locator.attr("data-status", "warn"))
          );
          assert.include(Locator.textOf(item), "warn");
          assert.include(Locator.textOf(item), "13:12");
          assert.isUndefined(
            Locator.query(item, Locator.className("event-reason"))
          );
        })
      )
  );

  it.effect("states truncation as the caller's line, not as an event", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(EventListProbe(options), {});
        const line = root.get(Locator.className("event-more"));
        assert.equal(Locator.textOf(line), more);
        assert.equal(
          Locator.all(root.container, Locator.className("event")).length,
          events.length
        );
      })
    )
  );
});

describe("the Timeline", () => {
  it.effect(
    "draws one decorative marker per event on a real ordered list",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* TestHost.mount(TimelineProbe(options), {});
          assert.equal(root.get(Locator.tag("ol")).tag, "ol");
          const markers = Locator.all(
            root.container,
            Locator.className("timeline-marker")
          );
          assert.equal(markers.length, events.length);
          for (const marker of markers) {
            assert.equal(marker.attrs?.["aria-hidden"], "true");
          }
        })
      )
  );

  it.effect("carries the same events as the list shape in the same order", () =>
    withHost(
      Effect.gen(function* () {
        const listRoot = yield* TestHost.mount(EventListProbe(options), {});
        const timelineRoot = yield* TestHost.mount(TimelineProbe(options), {});
        assert.deepEqual(eventTexts(timelineRoot), eventTexts(listRoot));
      })
    )
  );

  it.effect("states truncation as the caller's line, not as an event", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(TimelineProbe(options), {});
        const line = root.get(Locator.className("event-more"));
        assert.equal(Locator.textOf(line), more);
        assert.equal(
          Locator.all(root.container, Locator.className("event")).length,
          events.length
        );
      })
    )
  );
});
