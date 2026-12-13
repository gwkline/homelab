// The TimeRangePicker's data, all of it the caller's: a preset is a word,
// a token and a millisecond span, and the active range is either a preset
// from that list or the raw custom span the user typed. The component never
// reads a clock; the page turns these values into boundaries.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const TimeRangePreset = Schema.Struct({
  // The words the picker shows instead of the span ("Last 6 hours").
  label: Schema.String,
  // The boundary the caller will compute its range from.
  spanMs: Schema.Finite,
  // The stable token a URL and a pick carry; labels may change.
  value: Schema.String,
});

export type TimeRangePreset = typeof TimeRangePreset.Type;

export const TimeRangePresetRange = Schema.Struct({
  kind: Schema.Literal("preset"),
  label: Schema.String,
  spanMs: Schema.Finite,
  value: Schema.String,
});

export type TimeRangePresetRange = typeof TimeRangePresetRange.Type;

// The custom span stays as the user typed it. Parsing and validation are
// the page's, so the primitive never invents a boundary or a clock.
export const TimeRangeCustomRange = Schema.Struct({
  end: Schema.String,
  kind: Schema.Literal("custom"),
  start: Schema.String,
});

export type TimeRangeCustomRange = typeof TimeRangeCustomRange.Type;

export const TimeRange = Schema.Union([
  TimeRangePresetRange,
  TimeRangeCustomRange,
]);

export type TimeRange = typeof TimeRange.Type;

export const TimeRangePickerProps = Schema.Struct({
  // The range the page currently owns, rendered from its words.
  active: TimeRange,
  // The id base for the custom fields, owned by the caller like every
  // labelled control in the kit.
  id: Schema.String,
  // Gallery specimens start with the preset list open so a screenshot can
  // show the active option; a page leaves it closed to the user's press.
  presetOpen: Schema.optional(Schema.Boolean),
  presets: Schema.Array(TimeRangePreset),
  // The page's refusal sentence for an invalid custom span. Absent means
  // the last submission was acceptable (or none has happened).
  refusal: Schema.optional(Schema.String),
});

export type TimeRangePickerProps = typeof TimeRangePickerProps.Type;

// What the picker tells itself. A preset pick names the caller's token; a
// custom submit carries the raw fields, because validation is the page's.
export const TimeRangePickerMessage = UiSchema.TaggedEnum({
  PickedPreset: { value: Schema.String },
  SubmittedCustom: { end: Schema.String, start: Schema.String },
});

export type TimeRangePickerMessage = typeof TimeRangePickerMessage.Type;

// What leaves the picker: one typed event carrying the range as data, so
// the page decides what the range means.
export const TimeRangePickerEvents = UiSchema.TaggedEnum({
  PickedRange: { range: TimeRange },
});

export type TimeRangePickerEvents = typeof TimeRangePickerEvents.Type;
