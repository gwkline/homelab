import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  LogLabelMatcher,
  LogLine,
  LogLineFilter,
  LogQuery,
} from "../src/logline.ts";

const decodeLine = Schema.decodeUnknownResult(LogLine);
const decodeMatcher = Schema.decodeUnknownResult(LogLabelMatcher);
const decodeFilter = Schema.decodeUnknownResult(LogLineFilter);
const decodeQuery = Schema.decodeUnknownResult(LogQuery);
const encodeLine = Schema.encodeSync(LogLine);
const encodeMatcher = Schema.encodeSync(LogLabelMatcher);
const encodeFilter = Schema.encodeSync(LogLineFilter);
const encodeQuery = Schema.encodeSync(LogQuery);

// One line as Alloy ships it: the crash-looped factory worker in sandbox,
// with the bounded labels from deploy/loki/README.md. The timestamp is the
// millisecond form of what Loki's nanosecond field carries.
const crashLoopLine = {
  at: 1_766_000_000_000,
  labels: {
    container: "worker",
    job_name: "factory-worker-29f7c",
    namespace: "sandbox",
    pod: "factory-worker-29f7c-x2p9k",
    workload: "factory-worker",
  },
  line: 'level=error msg="back-off 5m0s restarting failed container=worker"',
};

// The Logs page's tail: one namespace, an error-ish line filter, no end
// because it keeps following.
const tail = {
  direction: "backward",
  end: null,
  labelMatchers: [{ key: "namespace", operator: "=", value: "agents" }],
  limit: 500,
  lineFilters: [{ operator: "|~", pattern: "(?i)error|fail|exception" }],
  start: 1_765_996_400_000,
};

it.prop(
  "log lines round-trip through encode and decode",
  [LogLine],
  ([line]) => {
    const decoded = Result.getOrThrow(decodeLine(encodeLine(line)));
    assert.deepEqual(decoded, line);
  }
);

it.prop(
  "label matchers round-trip through encode and decode",
  [LogLabelMatcher],
  ([matcher]) => {
    const decoded = Result.getOrThrow(decodeMatcher(encodeMatcher(matcher)));
    assert.deepEqual(decoded, matcher);
  }
);

it.prop(
  "line filters round-trip through encode and decode",
  [LogLineFilter],
  ([filter]) => {
    const decoded = Result.getOrThrow(decodeFilter(encodeFilter(filter)));
    assert.deepEqual(decoded, filter);
  }
);

it.prop(
  "log queries round-trip through encode and decode",
  [LogQuery],
  ([query]) => {
    const decoded = Result.getOrThrow(decodeQuery(encodeQuery(query)));
    assert.deepEqual(decoded, query);
  }
);

it("decodes a line with its stream labels and text unchanged", () => {
  const decoded = Result.getOrThrow(decodeLine(crashLoopLine));
  assert.deepEqual(decoded, crashLoopLine);
});

it("decodes a live tail query whose end is open", () => {
  const decoded = Result.getOrThrow(decodeQuery(tail));
  assert.isNull(decoded.end);
  assert.deepEqual(decoded.labelMatchers, [
    { key: "namespace", operator: "=", value: "agents" },
  ]);
});

it("an unknown direction is rejected", () => {
  assert.isTrue(
    Result.isFailure(decodeQuery({ ...tail, direction: "newest-first" }))
  );
});

it("a label key that cannot name a label is rejected", () => {
  const decoded = decodeMatcher({
    key: "names pace",
    operator: "=",
    value: "",
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("a limit of zero is an issue, not an empty page", () => {
  assert.isTrue(Result.isFailure(decodeQuery({ ...tail, limit: 0 })));
});

it("a negative timestamp is an issue, never clamped to the epoch", () => {
  assert.isTrue(Result.isFailure(decodeLine({ ...crashLoopLine, at: -1 })));
});
