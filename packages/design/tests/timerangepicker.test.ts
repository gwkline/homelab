// The TimeRangePicker contract: the active range renders in the caller's
// words, a preset pick and a custom submit leave through one typed event
// that the page's model owns, the custom span is sent unvalidated so the
// page can judge it, and the refusal sentence the page hands back is
// rendered verbatim. The URL codec follows the DataTable codec: round-trip
// exact, namespaced by key, and honest about refusing foreign values.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import {
  decodeTimeRangeUrl,
  encodeTimeRangeUrl,
  TimeRange,
  TimeRangePicker,
  TimeRangePickerEvents,
  TimeRangePickerMessage,
} from "../src/timerangepicker/index.ts";
import type {
  TimeRangePreset,
  TimeRangeUrlConfig,
} from "../src/timerangepicker/index.ts";

const PRESETS: readonly TimeRangePreset[] = [
  { label: "Last hour", spanMs: 3_600_000, value: "1h" },
  { label: "Last 6 hours", spanMs: 21_600_000, value: "6h" },
  { label: "Last day", spanMs: 86_400_000, value: "1d" },
];

const HOUR: TimeRange = {
  kind: "preset",
  label: "Last hour",
  spanMs: 3_600_000,
  value: "1h",
};

const SIX_HOURS: TimeRange = {
  kind: "preset",
  label: "Last 6 hours",
  spanMs: 21_600_000,
  value: "6h",
};

const CUSTOM: TimeRange = {
  end: "2026-12-10 08:00",
  kind: "custom",
  start: "2026-12-10 09:00",
};

const REFUSAL = "The end must come after the start.";

const CONFIG: TimeRangeUrlConfig = { key: "logs-range", presets: PRESETS };

const ProbeModel = Schema.Struct({ active: TimeRange });

const Probe = Html.component({
  message: TimeRangePickerEvents,
  model: ProbeModel,
  name: "TimeRangeProbe",
}).make({
  init: () => ({ active: HOUR }),
  update: {
    PickedRange: ($, { range }) => $.evolve({ active: range }),
  },
  view: (h, model) =>
    TimeRangePicker(h, {
      key: "range",
      onEmit: {
        PickedRange: ({ range }) =>
          TimeRangePickerEvents.PickedRange({ range }),
      },
      props: {
        active: model.active,
        id: "logs-range",
        presetOpen: true,
        presets: PRESETS,
      },
    }),
});

const at = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  locator: Locator.Locator
) => Locator.get(root.container, locator);

const currentWords = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>
) => Locator.textOf(at(root, Locator.className("time-range-current-value")));

const pointer = { button: 0, pointerType: "touch", x: 0, y: 0 };

describe("the TimeRangePicker", () => {
  it.effect("renders the active preset as its words, never its span", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(TimeRangePicker, {
        active: SIX_HOURS,
        id: "logs-range",
        presets: PRESETS,
      });
      assert.equal(currentWords(root), "Last 6 hours");
      assert.notInclude(currentWords(root), "21600000");
      assert.equal(
        Locator.textOf(at(root, Locator.className("select-value"))),
        "Last 6 hours"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a preset pick leaves as the typed PickedRange", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      assert.equal(currentWords(root), "Last hour");
      Locator.fire(
        at(root, Locator.attr("data-value", "6h")),
        "click",
        pointer
      );
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.active, SIX_HOURS);
      assert.equal(currentWords(root), "Last 6 hours");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a custom submit sends the raw span and the model owns it", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      Locator.fire(at(root, Locator.tag("form")), "submit", {
        fields: {
          "logs-range-end": "2026-12-10 10:00",
          "logs-range-start": "2026-12-10 09:00",
        },
      });
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.active, {
        end: "2026-12-10 10:00",
        kind: "custom",
        start: "2026-12-10 09:00",
      });
      assert.equal(currentWords(root), "2026-12-10 09:00 → 2026-12-10 10:00");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the page's refusal sentence verbatim", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(TimeRangePicker, {
        active: CUSTOM,
        id: "logs-range",
        presets: PRESETS,
        refusal: REFUSAL,
      });
      const alert = at(root, Locator.attr("role", "alert"));
      assert.include(Locator.textOf(alert), REFUSAL);
      assert.equal(alert.attrs["data-status"], "danger");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it("the message vocabulary names the pick and the submit", () => {
    assert.equal(
      TimeRangePickerMessage.PickedPreset({ value: "6h" })._tag,
      "PickedPreset"
    );
    assert.equal(
      TimeRangePickerMessage.SubmittedCustom({ end: "b", start: "a" })._tag,
      "SubmittedCustom"
    );
  });
});

describe("the TimeRangePicker URL codec", () => {
  it("round-trips a preset range through the caller's preset words", () => {
    assert.deepEqual(
      decodeTimeRangeUrl(CONFIG, encodeTimeRangeUrl(CONFIG, SIX_HOURS), HOUR),
      SIX_HOURS
    );
  });

  it("round-trips a custom span with separators and unicode", () => {
    const custom: TimeRange = {
      end: "2026-12-10 09:00; 50% = a,b ✓",
      kind: "custom",
      start: "2026-12-10 08:00; ünïcode",
    };
    assert.deepEqual(
      decodeTimeRangeUrl(CONFIG, encodeTimeRangeUrl(CONFIG, custom), HOUR),
      custom
    );
  });

  it("writes the caller's key and the range's token", () => {
    const encoded = encodeTimeRangeUrl(CONFIG, SIX_HOURS);
    assert.include(encoded, "key=logs-range");
    assert.include(encoded, "preset=6h");
    assert.notInclude(encoded, "21600000");
  });

  it("returns the fallback for a foreign key, version or preset", () => {
    const values = [
      "not-a-coded-value",
      "v1",
      "v2;key=logs-range;preset=1h",
      "v1;key=other;preset=1h",
      "v1;key=logs-range;preset=nope",
      "v1;key=logs-range;preset=1h,6h",
      "v1;key=logs-range;preset=1h;preset=6h",
      "v1;key=logs-range;preset=1h;custom=a,b",
      "v1;key=logs-range;bogus=x",
      "v1;key=logs-range;custom=only-one",
      "v1;key=logs-range;custom=,end",
      "v1;key=logs-range;custom=start,",
      "v1;key=logs-range;custom=%ZZ,ok",
      "v1;key=logs-range;custom=ok,%FF",
    ];
    for (const value of values) {
      assert.strictEqual(decodeTimeRangeUrl(CONFIG, value, HOUR), HOUR, value);
    }
  });

  it("returns the fallback for an absent value", () => {
    assert.strictEqual(decodeTimeRangeUrl(CONFIG, undefined, CUSTOM), CUSTOM);
    assert.strictEqual(decodeTimeRangeUrl(CONFIG, "", CUSTOM), CUSTOM);
  });
});
