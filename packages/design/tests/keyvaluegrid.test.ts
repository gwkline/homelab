// The KeyValueGrid contract: real description-list semantics, a caller's
// column count, an absent value marked rather than blank or zero, a long
// value that ellipsizes while keeping its full text, and copyable values
// that compose the landed CopyableValue rather than a second clipboard
// path. The clipboard is the environment's, so the copy test stubs it.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { afterEach, assert, describe, vi } from "vitest";

import type { KeyValueGridOptions } from "../src/keyvaluegrid/index.ts";
import { KeyValueGrid } from "../src/keyvaluegrid/index.ts";

const Probe = (options: KeyValueGridOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "KeyValueGridProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(KeyValueGrid(h, options)),
  });

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const mount = (options: KeyValueGridOptions) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(Probe(options), {});
    yield* TestHost.settle;
    return root;
  });

const classTokens = (node: Locator.Node): readonly string[] =>
  (node.attrs?.class ?? "").split(" ").filter((token) => token !== "");

const stubClipboard = (writeText: (value: string) => Promise<void>) => {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the KeyValueGrid list", () => {
  it.effect("reads every term with its value as a description list", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          facts: [
            { term: "Address", value: "10.0.0.12" },
            { term: "Role", value: "worker" },
          ],
        });
        const list = root.get(Locator.tag("dl"));
        assert.include(classTokens(list), "keyvaluegrid");
        const terms = root.all(Locator.tag("dt"));
        const values = root.all(Locator.tag("dd"));
        assert.lengthOf(terms, 2);
        assert.lengthOf(values, 2);
        for (const node of terms) {
          assert.include(classTokens(node), "keyvaluegrid-term");
        }
        for (const node of values) {
          assert.include(classTokens(node), "keyvaluegrid-value");
        }
        assert.deepEqual(
          terms.map((node) => Locator.textOf(node)),
          ["Address", "Role"]
        );
        assert.deepEqual(
          values.map((node) => Locator.textOf(node)),
          ["10.0.0.12", "worker"]
        );
      })
    )
  );

  it.effect("spreads the pairs over the caller's column count", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          columns: 2,
          facts: [
            { term: "Address", value: "10.0.0.12" },
            { term: "Role", value: "worker" },
            { term: "Cores", value: "16" },
          ],
        });
        const list = root.get(Locator.tag("dl"));
        assert.include(list.attrs?.style ?? "", "--keyvaluegrid-columns:2");
        assert.lengthOf(root.all(Locator.tag("dt")), 3);
        assert.lengthOf(root.all(Locator.tag("dd")), 3);
      })
    )
  );
});

describe("the KeyValueGrid absent value", () => {
  it.effect(
    "marks an unknown value with the repo's dash, never zero or blank",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mount({
            facts: [
              { term: "Scheduled on", value: undefined },
              { term: "Drained at", value: "" },
            ],
          });
          const values = root.all(Locator.tag("dd"));
          assert.lengthOf(values, 2);
          for (const node of values) {
            assert.equal(Locator.textOf(node), "—");
            assert.include(classTokens(node), "keyvaluegrid-value");
            assert.lengthOf(
              Locator.all(node, Locator.className("keyvaluegrid-absent")),
              1
            );
            assert.notEqual(Locator.textOf(node), "0");
          }
        })
      )
  );
});

describe("the KeyValueGrid copyable value", () => {
  it.effect(
    "composes the landed CopyableValue and copies the whole value",
    () =>
      withHost(
        Effect.gen(function* () {
          const written: string[] = [];
          stubClipboard((value) => {
            written.push(value);
            return Promise.resolve();
          });
          const root = yield* mount({
            facts: [{ copyable: true, term: "Address", value: "10.0.0.12" }],
          });
          const code = root.get(Locator.className("copyable-value-text"));
          assert.equal(code.tag, "code");
          assert.equal(Locator.textOf(code), "10.0.0.12");
          const button = root.get(Locator.tag("button"));
          assert.equal(button.attrs?.["aria-label"], "Copy Address");
          Locator.fire(button, "click");
          yield* TestHost.settle;
          assert.deepEqual(written, ["10.0.0.12"]);
          assert.equal(
            root.get(Locator.tag("button")).attrs?.["aria-label"],
            "Copied"
          );
        })
      )
  );

  it.effect(
    "keeps the full long value in the DOM, the title and the copy",
    () =>
      withHost(
        Effect.gen(function* () {
          const long =
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
          const written: string[] = [];
          stubClipboard((value) => {
            written.push(value);
            return Promise.resolve();
          });
          const root = yield* mount({
            facts: [
              { term: "Selector", value: long },
              { copyable: true, term: "Machine ID", value: long },
            ],
          });
          const plain = root.get(
            Locator.and(
              Locator.className("keyvaluegrid-value-text"),
              Locator.attr("title", long)
            )
          );
          assert.equal(Locator.textOf(plain), long);
          assert.equal(plain.attrs?.title, long);
          const code = root.get(Locator.className("copyable-value-text"));
          assert.equal(Locator.textOf(code), long);
          Locator.fire(root.get(Locator.tag("button")), "click");
          yield* TestHost.settle;
          assert.deepEqual(written, [long]);
        })
      )
  );
});
