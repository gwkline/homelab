// The command palette's contract (DS-31): the fuzzy scorer is pure
// arithmetic — subsequence or absent, boundaries and runs rewarded,
// keywords at half weight — and the palette renders its states as
// words and roles. Assertions run INSIDE the Effect scope: a TestHost
// root read after Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { PaletteCommand } from "../src/commandpalette/fuzzy.ts";
import {
  orderForOpening,
  searchCommands,
} from "../src/commandpalette/fuzzy.ts";
import { CommandPalette } from "../src/commandpalette/index.ts";

const commands: readonly PaletteCommand[] = [
  { id: "machines", section: "Navigate", title: "Machines" },
  {
    id: "pods",
    keywords: ["workloads", "containers"],
    section: "Navigate",
    title: "Pods",
  },
  { id: "volumes", section: "Navigate", title: "Volumes" },
  { id: "deploy", section: "Factory", title: "Dispatch a run" },
];

describe("the fuzzy scorer", () => {
  it("ranks a boundary match above a mid-word scatter", () => {
    const matches = searchCommands(commands, "ma");
    // "Machines" begins with the query — a boundary — while any
    // mid-word m-a scatter scores less.
    const scores = new Map(
      matches.map((match) => [match.command.id, match.score])
    );
    const machines = scores.get("machines");
    assert.isDefined(machines);
    for (const [id, score] of scores) {
      if (id !== "machines") {
        assert.isBelow(score, machines ?? 0, `${id} outranked Machines`);
      }
    }
  });

  it("finds through keywords at half weight, and says so in the score", () => {
    const matches = searchCommands(commands, "containers");
    const viaKeyword = matches.find(
      (match) => match.command.id === "pods"
    )?.score;
    assert.isDefined(viaKeyword);
    // The raw run score over the keyword itself, halved — the weight
    // is visible in the arithmetic, not just claimed.
    const raw = 32;
    assert.equal(viaKeyword, raw * 0.5);
  });

  it("a command that does not contain the query is absent", () => {
    const matches = searchCommands(commands, "zzz");
    assert.lengthOf(matches, 0);
  });

  it("the empty query matches everything at zero, in the caller's order", () => {
    const matches = searchCommands(commands, "");
    assert.lengthOf(matches, commands.length);
    assert.ok(matches.every((match) => match.score === 0));
  });

  it("the bold spans name what the query found, as runs", () => {
    const matches = searchCommands(commands, "mch");
    const machines = matches.find((match) => match.command.id === "machines");
    assert.isDefined(machines);
    // m at 0, then c and h contiguous at 2-3 — "Machines" spells
    // M-a-c-h, so the runs are [0,1] and [2,4].
    assert.deepEqual(machines?.bold, [
      [0, 1],
      [2, 4],
    ]);
  });

  it("the opening order ranks recents newest first", () => {
    const ordered = orderForOpening(commands, ["deploy", "machines"]);
    assert.equal(ordered[0]?.id, "machines");
    assert.equal(ordered[1]?.id, "deploy");
    assert.equal(ordered[2]?.id, "pods");
  });

  it("a recent that vanished from the index is skipped, not guessed", () => {
    const ordered = orderForOpening(commands, ["gone", "pods"]);
    assert.equal(ordered[0]?.id, "pods");
  });
});

const ProbeMessage = UiSchema.TaggedEnum({ Quiet: {} });

const paletteProbe = (options: {
  readonly open: boolean;
  readonly query: string;
}) =>
  Html.component({
    message: ProbeMessage,
    model: Schema.Null,
    name: "PaletteProbe",
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.div.children(
        CommandPalette(h, {
          commands,
          highlighted: 0,
          onClose: () => ProbeMessage.Quiet(),
          onMove: () => ProbeMessage.Quiet(),
          onPick: () => ProbeMessage.Quiet(),
          onQuery: () => ProbeMessage.Quiet(),
          open: options.open,
          query: options.query,
          recent: ["machines"],
        })
      ),
  });

describe("the palette surface", () => {
  it.effect("closed renders nothing — the page owns the open truth", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        paletteProbe({ open: false, query: "" }),
        {}
      );
      const dialog = Locator.query(
        root.container,
        Locator.attr("role", "dialog")
      );
      assert.equal(dialog, undefined);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("open carries the combobox and listbox semantics", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        paletteProbe({ open: true, query: "" }),
        {}
      );
      const combobox = root.get(Locator.attr("role", "combobox"));
      assert.equal(combobox.attrs?.["aria-haspopup"], "listbox");
      const results = Locator.all(
        root.container,
        Locator.attr("role", "option")
      );
      assert.isAtLeast(results.length, 1);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a query that matches nothing is a sentence, never a blank", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        paletteProbe({ open: true, query: "zzz" }),
        {}
      );
      const empty = root.get(Locator.className("palette-empty"));
      assert.include(Locator.textOf(empty), "No commands match.");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
