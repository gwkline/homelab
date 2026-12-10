// The TimeRangePicker: the caller's presets as a Select, the active range
// spelled in the caller's own words, and one custom-span form whose
// validity the page judges. A pick or a submit leaves as one typed event
// carrying the range as data; the page decides what that range means and
// how to refuse it. No clock is read here — every boundary is caller data.
import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";
import { InlineAlert } from "../inlinealert/index.ts";
import { Select } from "../select/index.ts";
import {
  TimeRangePickerEvents,
  TimeRangePickerMessage,
  TimeRangePickerProps,
} from "./model.ts";
import type { TimeRange } from "./model.ts";

import "./timerangepicker.css";

// The current range always reads as words: a preset's label, or the two
// strings the user typed. The millisecond span never reaches the screen.
const wordsOf = (range: TimeRange): string =>
  range.kind === "preset" ? range.label : `${range.start} → ${range.end}`;

export const TimeRangePicker = Html.component({
  events: TimeRangePickerEvents,
  message: TimeRangePickerMessage,
  model: Schema.Null,
  name: "TimeRangePicker",
  props: TimeRangePickerProps,
}).make({
  init: () => null,
  update: {
    PickedPreset: ($, { value }) => {
      const preset = $.props.presets.find((entry) => entry.value === value);
      return preset === undefined
        ? $.set($.model)
        : $.emit(
            TimeRangePickerEvents.PickedRange({
              range: {
                kind: "preset",
                label: preset.label,
                spanMs: preset.spanMs,
                value: preset.value,
              },
            })
          );
    },
    SubmittedCustom: ($, { end, start }) =>
      $.emit(
        TimeRangePickerEvents.PickedRange({
          range: { end, kind: "custom", start },
        })
      ),
  },
  view: (h) => {
    const { active } = h.props;
    const activePreset = active.kind === "preset" ? active.value : undefined;
    const startId = `${h.props.id}-start`;
    const endId = `${h.props.id}-end`;
    const customStart = active.kind === "custom" ? active.start : "";
    const customEnd = active.kind === "custom" ? active.end : "";

    return h.div.class("time-range").children(
      h.div
        .class("time-range-current")
        .children(
          h.span.class("time-range-current-label").children("Showing"),
          h.span.class("time-range-current-value").children(wordsOf(active))
        ),
      Select(h, {
        // A new active range names a new child: the landed Select holds its
        // own value, and the page's range is the truth when it changes
        // outside a pick (a URL load, a custom range).
        key: `presets-${activePreset ?? "custom"}`,
        onEmit: {
          Picked: ({ value }) => TimeRangePickerMessage.PickedPreset({ value }),
        },
        props: {
          defaultOpen: h.props.presetOpen,
          defaultValue: activePreset,
          items: h.props.presets.map((preset) => ({
            label: preset.label,
            value: preset.value,
          })),
          label: "Preset",
        },
      }),
      h.form
        .class("time-range-custom")
        .on("submit", ({ fields }) =>
          TimeRangePickerMessage.SubmittedCustom({
            end: fields[endId] ?? "",
            start: fields[startId] ?? "",
          })
        )
        .children(
          h.fieldset.class("time-range-fields").children(
            h.legend.class("time-range-legend").children("Custom range"),
            h.div.class("time-range-field").children(
              h.label
                .attr("for", startId)
                .class("time-range-field-label")
                .children("Start"),
              h.input
                .attrs({
                  id: startId,
                  name: startId,
                  type: "text",
                  value: customStart,
                })
                .class("time-range-input")
            ),
            h.div.class("time-range-field").children(
              h.label
                .attr("for", endId)
                .class("time-range-field-label")
                .children("End"),
              h.input
                .attrs({
                  id: endId,
                  name: endId,
                  type: "text",
                  value: customEnd,
                })
                .class("time-range-input")
            )
          ),
          Button(h, { label: "Use custom range", type: "submit" }),
          h.props.refusal === undefined
            ? null
            : InlineAlert(h, {
                kind: "danger",
                reason: h.props.refusal,
                role: "alert",
              })
        )
    );
  },
});

export {
  TimeRange,
  TimeRangeCustomRange,
  TimeRangePickerEvents,
  TimeRangePickerMessage,
  TimeRangePickerProps,
  TimeRangePreset,
  TimeRangePresetRange,
} from "./model.ts";
export { decodeTimeRangeUrl, encodeTimeRangeUrl } from "./url.ts";
export type { TimeRangeUrlConfig } from "./url.ts";
