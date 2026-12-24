import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { assert } from "vitest";

import type { Tokens } from "./contrast-colors.ts";
import { contrast, paint, readColor } from "./contrast-colors.ts";

const tokensCss = readFileSync(
  new URL("../src/tokens.css", import.meta.url),
  "utf-8"
);

const themeTokens = (theme: "light" | "dark"): Tokens => {
  const tokens: Record<string, string> = {};
  const css = tokensCss.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
  for (const match of css.matchAll(
    /(?<selectors>[^{}]+)\{(?<block>[^{}]*)\}/gu
  )) {
    const { selectors, block } = match.groups ?? {};
    if (
      !selectors
        ?.split(",")
        .some((selector) =>
          [":root", `[data-theme="${theme}"]`].includes(selector.trim())
        ) ||
      block === undefined
    ) {
      continue;
    }
    for (const declaration of block.matchAll(
      /--(?<name>[\w-]+):\s*(?<value>[^;]+);/gu
    )) {
      const { name, value } = declaration.groups ?? {};
      if (name !== undefined && value !== undefined) {
        tokens[name] = value.trim();
      }
    }
  }
  return tokens;
};

const light = themeTokens("light");
const dark = themeTokens("dark");

const AA = 4.5;
const textTokens = [
  "fg",
  "fg-muted",
  "fg-subtle",
  "accent",
  "ok",
  "warn",
  "danger",
  "info",
] as const;
const restingSurfaces = [
  "bg",
  "surface",
  "surface-muted",
  "raised",
  "sunken",
] as const;
type Background = readonly [token: string, under?: string];

const backgroundsFor = (token: string): readonly Background[] => {
  if (token === "accent-fg") {
    return [["accent"]];
  }
  if (token === "primary-fg") {
    return [["primary"], ["primary-hover"]];
  }
  const backgrounds: Background[] = [
    ...restingSurfaces.map((surface) => [surface] as const),
    ["fill-1", "surface"],
    ["fill-2", "surface"],
    ["fill-1", "raised"],
  ];
  if (token === "fg" || token === "fg-subtle") {
    backgrounds.push(
      ["field", "surface"],
      ["field", "raised"],
      ["control"],
      ["control-hover"]
    );
  }
  if (token === "fg" || token === "fg-muted") {
    backgrounds.push(
      ["accent-surface", "surface"],
      ["accent-surface", "raised"]
    );
  }
  if (
    token === "accent" ||
    token === "info" ||
    token === "ok" ||
    token === "warn" ||
    token === "danger"
  ) {
    backgrounds.push(
      [`${token}-surface`, "surface"],
      [`${token}-surface`, "raised"]
    );
  }
  if (token === "danger") {
    backgrounds.push(["danger-hover", "surface"], ["danger-hover", "raised"]);
  }
  return backgrounds;
};

const checkTheme = (theme: Tokens, label: string): [string, number][] => {
  const color = (name: string) => readColor(theme, `var(--${name})`);
  const bg = paint(color("bg"), [1, 1, 1]);
  const results: [string, number][] = [];
  for (const token of [...textTokens, "accent-fg", "primary-fg"]) {
    for (const [background, under] of backgroundsFor(token)) {
      const base = under === undefined ? bg : paint(color(under), bg);
      const backRgb = paint(color(background), base);
      const fgRgb = paint(color(token), backRgb);
      const layers = under === undefined ? "" : ` over --${under}`;
      results.push([
        `${label} --${token} on --${background}${layers}`,
        contrast(fgRgb, backRgb),
      ]);
    }
  }
  return results;
};

it("resolves nested references and premultiplies transparent OKLCH washes", () => {
  const tokens = {
    wash: "var(--tint)",
    tint: "color-mix(in oklch, var(--ink) 20%, transparent)",
    ink: "oklch(0.5 0.1 30 / 50%)",
  };
  const wash = readColor(tokens, "var(--wash)");
  assert.closeTo(wash.l, 0.5, 1e-10);
  assert.closeTo(wash.c, 0.1, 1e-10);
  assert.equal(wash.h, 30);
  assert.equal(wash.alpha, 0.1);
  assert.deepEqual(
    paint(readColor(tokens, "transparent"), [0.2, 0.4, 0.6]),
    [0.2, 0.4, 0.6]
  );
});

it("rejects missing and cyclic references rather than skipping contrast pairs", () => {
  assert.throws(
    () => readColor({}, "var(--absent)"),
    "Missing color token: --absent"
  );
  assert.throws(
    () => readColor({ a: "var(--b)", b: "var(--a)" }, "var(--a)"),
    "Cyclic token reference: --a"
  );
  assert.throws(() => readColor({}, ""), "Unsupported contrast color");
});

it("every text token meets WCAG AA against every background it is painted on", () => {
  const results = [...checkTheme(light, "light"), ...checkTheme(dark, "dark")];
  const failing = results.filter(([, ratio]) => ratio < AA);
  const report = failing
    .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`)
    .join("\n");
  assert.deepEqual(failing, [], `pairs under ${AA}:1:\n${report}`);
});

it("disabled control labels meet the same token contrast threshold in both themes", () => {
  const disabledPairs = [
    ...checkTheme(light, "light"),
    ...checkTheme(dark, "dark"),
  ].filter(([name]) => name.endsWith("--fg-subtle on --surface-muted"));
  assert.equal(
    disabledPairs.length,
    2,
    "each theme reports the disabled label pair"
  );
  const failing = disabledPairs.filter(([, ratio]) => ratio < AA);
  assert.deepEqual(
    failing,
    [],
    `disabled labels use --fg-subtle on --surface-muted and must meet ${AA}:1:\n${failing
      .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`)
      .join("\n")}`
  );
});
