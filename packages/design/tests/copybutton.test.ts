// The CopyButton contract: the base name is "Copy <what>", a successful write
// changes that name to "Copied" and shows a checkmark, a rejected write says
// "Copy failed", and an inline value composes the readable text with the same
// working control. The clipboard itself is the environment's, so each test
// stubs the write and asserts the states around it.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { afterEach, assert, describe, vi } from "vitest";

import type { CopyButtonProps } from "../src/copybutton/index.ts";
import { CopyButton, CopyableValue } from "../src/copybutton/index.ts";

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const mountCopyButton = (props: CopyButtonProps) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(CopyButton, props);
    yield* TestHost.settle;
    return root;
  });

const stubClipboard = (writeText: (value: string) => Promise<void>) => {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
};

// The pair is a view fragment, so a probe gives it a component to live in;
// the probe itself has no state of its own.
const CopyableValueProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "CopyableValueProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    CopyableValue(h, {
      key: "pair",
      props: { label: "namespace", value: "prod" },
    }),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the CopyButton name", () => {
  it.effect("is the base name Copy <what> before any write", () =>
    withHost(
      Effect.gen(function* () {
        stubClipboard(() => Promise.resolve());
        const root = yield* mountCopyButton({
          label: "namespace",
          value: "prod",
        });
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copy namespace");
        assert.isUndefined(button.attrs?.["aria-label"]);
      })
    )
  );

  it.effect("can seed the confirmation state a gallery shows", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountCopyButton({
          initialStatus: "copied",
          label: "namespace",
          value: "prod",
        });
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copied");
        assert.equal(root.get(Locator.tag("use")).attrs?.href, "#icon-check");
      })
    )
  );
});

describe("the CopyButton write", () => {
  it.effect("copies the value and names the confirmation Copied", () =>
    withHost(
      Effect.gen(function* () {
        const written: string[] = [];
        stubClipboard((value) => {
          written.push(value);
          return Promise.resolve();
        });
        const root = yield* mountCopyButton({
          label: "namespace",
          value: "prod",
        });
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        assert.deepEqual(written, ["prod"]);
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copied");
        assert.equal(root.get(Locator.tag("use")).attrs?.href, "#icon-check");
      })
    )
  );

  it.effect("names a rejected write Copy failed instead of going silent", () =>
    withHost(
      Effect.gen(function* () {
        stubClipboard(() => Promise.reject(new Error("clipboard denied")));
        const root = yield* mountCopyButton({
          label: "namespace",
          value: "prod",
        });
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copy failed");
        assert.equal(
          root.get(Locator.tag("use")).attrs?.href,
          "#icon-triangleAlert"
        );
      })
    )
  );
});

describe("the copyable inline value", () => {
  it.effect("shows the value as text with the working control beside it", () =>
    withHost(
      Effect.gen(function* () {
        const written: string[] = [];
        stubClipboard((value) => {
          written.push(value);
          return Promise.resolve();
        });
        const root = yield* TestHost.mount(CopyableValueProbe, {});
        yield* TestHost.settle;
        const value = root.get(Locator.className("copyable-value-text"));
        assert.equal(value.tag, "code");
        assert.equal(Locator.textOf(value), "prod");
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copy namespace");
        Locator.fire(button, "click");
        yield* TestHost.settle;
        assert.deepEqual(written, ["prod"]);
        assert.equal(Locator.textOf(root.get(Locator.tag("button"))), "Copied");
      })
    )
  );
});
