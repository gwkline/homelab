// The LogViewer's contract (DS-33): the ANSI parser is pure honesty
// — recognised SGR applied, everything else stripped, plain lines
// untouched — and the viewer renders its states as words and roles:
// the follow window names what it hides, the search highlights
// literally, empty is a sentence. Assertions run INSIDE the Effect
// scope: a TestHost root read after Effect.scoped completes sees an
// unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { parseAnsiLine } from "../src/logviewer/ansi.ts";
import { LogViewer } from "../src/logviewer/index.ts";

describe("the ANSI parser", () => {
  it("passes a plain line through as one untouched span", () => {
    const spans = parseAnsiLine("level=info msg=started");
    assert.lengthOf(spans, 1);
    assert.deepEqual(spans[0]?.text, "level=info msg=started");
    assert.equal(spans[0]?.bold, false);
    assert.equal(spans[0]?.colour, undefined);
  });

  it("applies the colour a real writer emits, then resets", () => {
    const spans = parseAnsiLine("a\u001B[31mred\u001B[0mplain");
    assert.deepEqual(
      spans.map((span) => ({ colour: span.colour, text: span.text })),
      [
        { colour: undefined, text: "a" },
        { colour: 31, text: "red" },
        { colour: undefined, text: "plain" },
      ]
    );
  });

  it("carries bold and colour together, and clears bold with 22", () => {
    const spans = parseAnsiLine("\u001B[1;35mbold purple\u001B[22mjust purple");
    assert.equal(spans[0]?.bold, true);
    assert.equal(spans[0]?.colour, 35);
    assert.equal(spans[1]?.bold, false);
    assert.equal(spans[1]?.colour, 35);
  });

  it("strips sequences it has no colour for, keeping the text", () => {
    const spans = parseAnsiLine("keep\u001B[2Kkeep\u001B[38;5;200mxtrue");
    const joined = spans.map((span) => span.text).join("");
    // The truecolour sequence is not in the palette: its text renders,
    // its colour does not.
    assert.equal(joined, "keepkeepxtrue");
    assert.ok(spans.every((span) => span.colour === undefined));
  });

  it("leaves an unterminated sequence as literal text", () => {
    const spans = parseAnsiLine("cut\u001B[3");
    assert.equal(spans[0]?.text, "cut\u001B[3");
  });
});

const ProbeMessage = UiSchema.TaggedEnum({ Toggled: {} });

const lineOf = (text: string, at?: string) => ({
  ...(at === undefined ? {} : { at }),
  text,
});

const probeOf = (options: {
  readonly follow: boolean;
  readonly query?: string;
  readonly wrap?: boolean;
}) =>
  Html.component({
    message: ProbeMessage,
    model: Schema.Null,
    name: "LogProbe",
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.div.children(
        LogViewer(h, {
          follow: options.follow,
          label: "fixture log",
          onToggleFollow: () => ProbeMessage.Toggled(),
          onToggleWrap: () => ProbeMessage.Toggled(),
          lines: [
            lineOf("\u001B[32mready\u001B[0m: listening", "12:00:01"),
            lineOf("request served", "12:00:02"),
            lineOf("connection reset by peer", "12:00:03"),
          ],
          query: options.query,
          window: 2,
          wrap: options.wrap,
        })
      ),
  });

describe("the log viewer", () => {
  it.effect(
    "following names what the window hides — the truncation is never silent",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probeOf({ follow: true }), {});
        const truncated = root.get(Locator.className("log-truncated"));
        assert.include(
          Locator.textOf(truncated),
          "1 earlier lines are paused behind this window"
        );
        // The window holds the newest: the first line is NOT rendered.
        const text = root.text();
        assert.include(text, "connection reset by peer");
        assert.notInclude(text, "listening");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("paused at the top renders the whole buffer", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(probeOf({ follow: false }), {});
      const text = root.text();
      assert.include(text, "listening");
      assert.include(text, "connection reset by peer");
      const toggles = Locator.all(
        root.container,
        Locator.className("log-toggle")
      );
      assert.isAtLeast(toggles.length, 1);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("the search highlights literally, and only the match", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        probeOf({ follow: false, query: "reset" }),
        {}
      );
      const mark = root.get(Locator.tag("mark"));
      assert.equal(Locator.textOf(mark), "reset");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("an empty buffer is a sentence, never a blank box", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Html.component({
          message: ProbeMessage,
          model: Schema.Null,
          name: "EmptyLogProbe",
        }).make({
          init: () => null,
          update: () => null,
          view: (h) =>
            h.div.children(LogViewer(h, { label: "fixture log", lines: [] })),
        }),
        {}
      );
      const empty = root.get(Locator.className("log-empty"));
      assert.include(Locator.textOf(empty), "No lines have arrived yet.");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
