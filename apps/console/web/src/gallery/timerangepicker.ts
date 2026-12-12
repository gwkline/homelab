// The TimeRangePicker gallery entry (DS-36): the preset menu open on an
// active preset, and a custom span the page has refused with a sentence,
// beside the value the active range encodes to in the URL. Pure rendering:
// the pickers are specimens, so no page model answers their events.
import {
  encodeTimeRangeUrl,
  TimeRangePicker,
} from "@homelab/design/TimeRangePicker";
import type {
  TimeRange,
  TimeRangePreset,
  TimeRangeUrlConfig,
} from "@homelab/design/TimeRangePicker";
import type { Html } from "effect/ui/html";

const PRESETS: readonly TimeRangePreset[] = [
  { label: "Last hour", spanMs: 3_600_000, value: "1h" },
  { label: "Last 6 hours", spanMs: 21_600_000, value: "6h" },
  { label: "Last day", spanMs: 86_400_000, value: "1d" },
  { label: "Last week", spanMs: 604_800_000, value: "1w" },
];

const ACTIVE: TimeRange = {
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

const REFUSAL =
  "The end must come after the start — the range would run backwards.";

const CONFIG: TimeRangeUrlConfig = { key: "gallery-range", presets: PRESETS };

export const TimeRangePickerGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "TimeRangePicker" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("TimeRangePicker")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The preset menu shows the active range in the caller's words; a custom span is sent to the page, which refuses an invalid one in its own sentence."
          ),
        TimeRangePicker(h, {
          key: "timerange-preset",
          props: {
            active: ACTIVE,
            id: "gallery-range",
            presetOpen: true,
            presets: PRESETS,
          },
        }),
        TimeRangePicker(h, {
          key: "timerange-custom",
          props: {
            active: CUSTOM,
            id: "gallery-custom-range",
            presets: PRESETS,
            refusal: REFUSAL,
          },
        }),
        h.p
          .class("url-state-line")
          .children(
            h.span.class("url-state-label").children("Encoded: "),
            h.code.children(encodeTimeRangeUrl(CONFIG, ACTIVE))
          )
      )
    );
