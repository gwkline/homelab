import { Schema } from "effect";

// The order Loki returns matched lines in. Backward is newest first, which
// is what a log view shows by default; forward is oldest first, used when
// following a tail from a known start.
export const LogDirection = Schema.Literals(["forward", "backward"]);
export type LogDirection = typeof LogDirection.Type;

// The four matchers a Loki stream selector accepts for one label. The client
// turns one of these into LogQL and escapes the value.
export const LogLabelOperator = Schema.Literals(["=", "!=", "=~", "!~"]);
export type LogLabelOperator = typeof LogLabelOperator.Type;

// A selector key is a Prometheus label name. A key that cannot name a label
// is an issue at the boundary instead of a filter the server silently
// ignores, so the grammar is closed.
const LogLabelName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z_][a-zA-Z0-9_]*$/u)
);

// One label filter of a stream selector: `namespace="agents"` or
// `workload!~"console"`.
export const LogLabelMatcher = Schema.Struct({
  key: LogLabelName,
  operator: LogLabelOperator,
  value: Schema.String,
});
export type LogLabelMatcher = typeof LogLabelMatcher.Type;

// The line filters Loki applies after the stream selector. `|=` keeps lines
// containing the text, `!=` drops them, `|~` and `!~` match a regexp.
export const LogLineFilterOperator = Schema.Literals(["|=", "!=", "|~", "!~"]);
export type LogLineFilterOperator = typeof LogLineFilterOperator.Type;

export const LogLineFilter = Schema.Struct({
  operator: LogLineFilterOperator,
  pattern: Schema.String,
});
export type LogLineFilter = typeof LogLineFilter.Type;

// One line as the viewer renders it: the stream labels Loki returned with
// it, the exact text, and the time. Loki's API sends nanoseconds as a string
// because a JavaScript number cannot hold them exactly; the client narrows
// to milliseconds before this boundary. A negative time is not a log line,
// so it fails rather than being clamped.
export const LogLine = Schema.Struct({
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  labels: Schema.Record(Schema.String, Schema.String),
  line: Schema.String,
});
export type LogLine = typeof LogLine.Type;

// The query the Logs page asks Loki for. end is null for a live tail, which
// has no end until the user stops it; start is required so every line has a
// lower bound. limit bounds one page, so it must be a positive integer.
export const LogQuery = Schema.Struct({
  direction: LogDirection,
  end: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  labelMatchers: Schema.Array(LogLabelMatcher),
  limit: Schema.Int.check(Schema.isGreaterThan(0)),
  lineFilters: Schema.Array(LogLineFilter),
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type LogQuery = typeof LogQuery.Type;
