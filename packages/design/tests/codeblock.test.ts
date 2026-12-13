// The CodeBlock and YAML viewer contract: the caption names the listing
// and the copy control, the body is a preformatted region so indentation
// and blank lines survive exactly, and the YAML viewer's numbers are the
// caller's choice rather than part of the copied document. Each copy test
// stubs the clipboard the way the CopyButton contract does, because the
// write is the environment's.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { afterEach, assert, describe, vi } from "vitest";

import { CodeBlock, YamlViewer } from "../src/codeblock/index.ts";

const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: panel
  namespace: homelab

spec:
  replicas: 2
  containers:
    - name: panel
      args:
        - --listen
`;

const CodeBlockProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "CodeBlockProbe",
  props: Schema.Struct({ value: Schema.String }),
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => CodeBlock(h, { label: "deploy.yaml", value: h.props.value }),
});

const YamlProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "YamlProbe",
  props: Schema.Struct({
    lineNumbers: Schema.optional(Schema.Boolean),
    value: Schema.String,
  }),
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    YamlViewer(h, {
      label: "deploy.yaml",
      lineNumbers: h.props.lineNumbers,
      value: h.props.value,
    }),
});

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const mountCodeBlock = (value: string) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(CodeBlockProbe, { value });
    yield* TestHost.settle;
    return root;
  });

const mountYaml = (value: string, lineNumbers: boolean) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(YamlProbe, { lineNumbers, value });
    yield* TestHost.settle;
    return root;
  });

const stubClipboard = (writeText: (value: string) => Promise<void>) => {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the CodeBlock", () => {
  it.effect("is a labelled region that names its copy control", () =>
    withHost(
      Effect.gen(function* () {
        stubClipboard(() => Promise.resolve());
        const root = yield* mountCodeBlock(manifest);
        const figure = root.get(Locator.tag("figure"));
        assert.equal(figure.attrs?.["aria-label"], "deploy.yaml");
        const caption = root.get(Locator.className("codeblock-label"));
        assert.equal(Locator.textOf(caption), "deploy.yaml");
        const button = root.get(Locator.tag("button"));
        assert.equal(Locator.textOf(button), "Copy deploy.yaml");
      })
    )
  );

  it.effect("preserves the document's whitespace exactly", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountCodeBlock(manifest);
        const pre = root.get(Locator.tag("pre"));
        assert.include(pre.attrs?.class ?? "", "codeblock-pre");
        const code = root.get(Locator.tag("code"));
        assert.equal(Locator.textOf(code), manifest);
      })
    )
  );

  it.effect("copies the whole document through the labelled control", () =>
    withHost(
      Effect.gen(function* () {
        const written: string[] = [];
        stubClipboard((value) => {
          written.push(value);
          return Promise.resolve();
        });
        const root = yield* mountCodeBlock(manifest);
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        assert.deepEqual(written, [manifest]);
        assert.equal(Locator.textOf(root.get(Locator.tag("button"))), "Copied");
      })
    )
  );
});

describe("the YAML viewer", () => {
  it.effect("renders the stringified document unchanged without numbers", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountYaml(manifest, false);
        assert.equal(
          Locator.all(root.container, Locator.attr("data-line-number", "true"))
            .length,
          0
        );
        assert.equal(Locator.textOf(root.get(Locator.tag("code"))), manifest);
      })
    )
  );

  it.effect("numbers each line only when the caller asks", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountYaml(manifest, true);
        const numbers = Locator.all(
          root.container,
          Locator.attr("data-line-number", "true")
        );
        const lineCount = manifest.split("\n").length;
        assert.equal(numbers.length, lineCount);
        for (const [index, number] of numbers.entries()) {
          assert.equal(Locator.textOf(number), String(index + 1));
          assert.equal(number.attrs?.["aria-hidden"], "true");
        }
      })
    )
  );

  it.effect("keeps the copy value free of the line numbers", () =>
    withHost(
      Effect.gen(function* () {
        const written: string[] = [];
        stubClipboard((value) => {
          written.push(value);
          return Promise.resolve();
        });
        const root = yield* mountYaml(manifest, true);
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        assert.deepEqual(written, [manifest]);
      })
    )
  );
});

const baseCss = readFileSync(
  new URL("../src/base.css", import.meta.url),
  "utf-8"
);

const rule = (selector: string): string => {
  const start = baseCss.indexOf(`${selector} {`);
  if (start === -1) {
    return "";
  }
  return baseCss.slice(start, baseCss.indexOf("}", start));
};

describe("the CodeBlock stylesheet", () => {
  it("scrolls long lines instead of wrapping them", () => {
    assert.include(rule(".codeblock-pre"), "overflow-x: auto");
    assert.include(rule(".codeblock-pre"), "white-space: pre");
  });

  it("keeps line numbers from relying on colour alone", () => {
    assert.include(
      rule(".yaml-line-number"),
      "font-weight: var(--weight-regular)"
    );
    assert.include(rule(".yaml-line-number"), "user-select: none");
  });
});
