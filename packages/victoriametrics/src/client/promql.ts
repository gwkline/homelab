import { Schema } from "effect";

// The four PromQL matcher operators. Literal so a decoded matcher can
// never carry an operator the API cannot mean.
const LabelMatchOp = Schema.Literals(["=", "!=", "=~", "!~"]);

// One label matcher. The value is untrusted — it is a node, pod or
// namespace name from the API — so it is escaped before it reaches the
// query text; the name is a constant chosen by the caller.
export const LabelMatcher = Schema.Struct({
  name: Schema.String,
  op: LabelMatchOp,
  value: Schema.String,
});
export type LabelMatcher = typeof LabelMatcher.Type;

// PromQL string-literal escaping: backslash first, then the characters
// that can end the literal or start an escape. A value that contains
// `"} or vector(1)` stays a string instead of becoming a second query.
export const escapeLabelValue = (value: string): string =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");

// One `name<op>"value"` matcher, with the value escaped.
export const renderMatcher = (matcher: LabelMatcher): string =>
  `${matcher.name}${matcher.op}"${escapeLabelValue(matcher.value)}"`;

// A metric selector: the metric name plus its matchers. An empty
// matcher list renders the bare metric, which selects every series.
export const selector = (
  metric: string,
  matchers: readonly LabelMatcher[]
): string =>
  matchers.length === 0
    ? metric
    : `${metric}{${matchers.map(renderMatcher).join(",")}}`;
