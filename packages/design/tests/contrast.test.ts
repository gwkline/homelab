// The tokens are a contract: every pair the UI paints as text on a
// background must meet WCAG AA (4.5:1) in both themes. This computes real
// contrast from tokens.css — resolving the semantic tokens' references
// into the neutral ramp, alpha-compositing the status surfaces in the
// dark theme — so a token that quietly slips under the line fails CI
// instead of shipping.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { assert } from "vitest";

const tokensCss = readFileSync(
  new URL("../src/tokens.css", import.meta.url),
  "utf-8"
);

type Rgb = readonly [number, number, number];

interface TokenBlock {
  readonly colors: Readonly<Record<string, string>>;
  readonly surfaces: Readonly<Record<string, string>>;
}

// One theme block: var declarations, colours resolved to concrete RGB.
const parseBlock = (block: string): TokenBlock => {
  const colors: Record<string, string> = {};
  for (const match of block.matchAll(
    /--(?<name>[\w-]+):\s*(?<value>[^;]+);/gu
  )) {
    colors[match.groups?.name ?? ""] = (match.groups?.value ?? "").trim();
  }
  const surfaces: Record<string, string> = {};
  for (const [name, value] of Object.entries(colors)) {
    if (name.endsWith("-surface")) {
      surfaces[name] = value;
    }
  }
  return { colors, surfaces };
};

const darkStart = tokensCss.indexOf('[data-theme="dark"]');
const densityStart = tokensCss.indexOf('[data-density="compact"]');
const light = parseBlock(tokensCss.slice(0, darkStart));
const dark = parseBlock(tokensCss.slice(darkStart, densityStart));

// The ramp is one reference deep: a semantic token points at a ramp
// step, and the step is a literal colour.
const resolveRef = (block: TokenBlock, value: string): string => {
  const match = /^var\(--(?<name>[\w-]+)\)$/u.exec(value);
  const name = match?.groups?.name;
  if (name === undefined) {
    return value;
  }
  return block.colors[name] ?? value;
};

const hexToRgb = (value: string): Rgb | null => {
  const match =
    /^#(?<r>[0-9a-fA-F]{2})(?<g>[0-9a-fA-F]{2})(?<b>[0-9a-fA-F]{2})$/u.exec(
      value
    );
  if (match?.groups === undefined) {
    return null;
  }
  const { r, g, b } = match.groups;
  return [
    Number.parseInt(r ?? "", 16),
    Number.parseInt(g ?? "", 16),
    Number.parseInt(b ?? "", 16),
  ];
};

const RGBA =
  /^rgba?\(\s*(?<r>\d+)[\s,]+(?<g>\d+)[\s,]+(?<b>\d+)(?:[\s/]+(?<a>[\d.]+)%?)?\)$/u;

// Alpha values composite over the theme background, as the browser does.
const toRgb = (block: TokenBlock, value: string, over: Rgb): Rgb | null => {
  const resolved = resolveRef(block, value);
  const hex = hexToRgb(resolved);
  if (hex !== null) {
    return hex;
  }
  const match = RGBA.exec(resolved);
  if (match?.groups === undefined) {
    return null;
  }
  const { r, g, b, a } = match.groups;
  const alpha = a === undefined ? 1 : Number(a);
  return [
    alpha * Number(r) + (1 - alpha) * over[0],
    alpha * Number(g) + (1 - alpha) * over[1],
    alpha * Number(b) + (1 - alpha) * over[2],
  ];
};

const linearize = (channel: number): number => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

const luminance = (rgb: Rgb): number =>
  0.2126 * linearize(rgb[0]) +
  0.7152 * linearize(rgb[1]) +
  0.0722 * linearize(rgb[2]);

const contrast = (a: Rgb, b: Rgb): number => {
  const first = luminance(a);
  const second = luminance(b);
  const hi = Math.max(first, second);
  const lo = Math.min(first, second);
  return (hi + 0.05) / (lo + 0.05);
};

const AA = 4.5;

// Every token used as a text colour, and the backgrounds it is painted
// on. Text sits on the page, on a surface, and on a muted surface; a
// status colour also sits on its own status surface; a filled
// control's text sits on its fill.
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

const backgroundsFor = (token: string): readonly string[] => {
  if (token === "accent-fg") {
    return ["accent"];
  }
  const own = [`${token}-surface`];
  return ["bg", "surface", "surface-muted", ...own];
};

const checkTheme = (theme: TokenBlock, label: string): [string, number][] => {
  const results: [string, number][] = [];
  const bg = toRgb(theme, theme.colors.bg ?? "", [255, 255, 255]);
  if (bg === null) {
    assert.fail(`${label} bg must be a colour`);
  }
  const bgRgb = bg;

  const paint = (token: string): Rgb => {
    const value = theme.colors[token];
    assert.isDefined(value, `${label} --${token} must exist`);
    const fg = toRgb(theme, value ?? "", bgRgb);
    if (fg === null) {
      assert.fail(`${label} --${token} must be a colour`);
    }
    return fg;
  };

  const ground = (name: string): Rgb | null =>
    toRgb(theme, theme.colors[name] ?? "", bgRgb);

  for (const token of [...textTokens, "accent-fg"] as const) {
    const fgRgb = paint(token);
    for (const background of backgroundsFor(token)) {
      const backRgb = ground(background);
      if (backRgb === null) {
        continue;
      }
      results.push([
        `${label} --${token} on --${background}`,
        contrast(fgRgb, backRgb),
      ]);
    }
  }
  return results;
};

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
