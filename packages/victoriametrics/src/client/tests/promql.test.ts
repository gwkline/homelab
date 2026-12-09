import { it } from "@effect/vitest";
import { Schema } from "effect";
import { assert } from "vitest";

import { escapeLabelValue, renderMatcher, selector } from "../promql.ts";

// What a PromQL string literal means: the repository only needs to prove
// the escape, so the inverse maps the three escapes back.
const unescape = (escaped: string): string =>
  escaped.replaceAll(/\\(?<char>.)/gsu, (_match, char: string) => {
    if (char === "n") {
      return "\n";
    }
    if (char === "r") {
      return "\r";
    }
    if (char === "t") {
      return "\t";
    }
    return char;
  });

it("a plain value is unchanged", () => {
  assert.equal(escapeLabelValue("server-01"), "server-01");
});

it("a backslash is doubled before the quote escape is added", () => {
  assert.equal(escapeLabelValue("a\\b"), "a\\\\b");
  assert.equal(escapeLabelValue('a\\"b'), 'a\\\\\\"b');
});

it("every quote and control character is escaped", () => {
  assert.equal(escapeLabelValue('a"b'), 'a\\"b');
  assert.equal(escapeLabelValue("a\nb"), "a\\nb");
  assert.equal(escapeLabelValue("a\rb"), "a\\rb");
  assert.equal(escapeLabelValue("a\tb"), "a\\tb");
});

it("a value cannot close its own string and start another expression", () => {
  const matcher = renderMatcher({
    name: "instance",
    op: "=",
    value: 'a"} or vector(1) #',
  });
  assert.equal(matcher, 'instance="a\\"} or vector(1) #"');
  assert.equal(
    selector("node_cpu_seconds_total", [
      { name: "instance", op: "=", value: 'a"} or vector(1) #' },
    ]),
    'node_cpu_seconds_total{instance="a\\"} or vector(1) #"}'
  );
});

it("a regex matcher keeps its operator and only the literal is escaped", () => {
  assert.equal(
    renderMatcher({ name: "pod", op: "=~", value: "api-.+" }),
    'pod=~"api-.+"'
  );
});

it("a selector without matchers is the bare metric", () => {
  assert.equal(selector("up", []), "up");
});

it.prop(
  "escaping a label value round-trips through its literal",
  [Schema.String],
  ([value]) => {
    assert.equal(unescape(escapeLabelValue(value)), value);
  }
);
