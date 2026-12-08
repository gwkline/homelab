// The tokens are a contract: every pair the UI paints as text on a
// background must meet WCAG AA (4.5:1) in both themes. This computes real
// contrast from tokens.css — including the alpha-composited status
// surfaces in the dark theme — so a token that quietly slips under the
// line fails CI instead of shipping.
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
const motionStart = tokensCss.indexOf("--dur-fast");
const light = parseBlock(tokensCss.slice(0, darkStart));
const dark = parseBlock(tokensCss.slice(darkStart, motionStart));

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
const toRgb = (value: string, over: Rgb): Rgb | null => {
  const hex = hexToRgb(value);
  if (hex !== null) {
    return hex;
  }
  const match = RGBA.exec(value);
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

// Every token used as a text colour, against both page surfaces and its
// own status surface where one exists.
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

const checkTheme = (theme: TokenBlock, label: string): [string, number][] => {
  const results: [string, number][] = [];
  const bg = toRgb(theme.colors.bg ?? "", [255, 255, 255]);
  const surface = toRgb(theme.colors.surface ?? "", [255, 255, 255]);
  if (bg === null || surface === null) {
    assert.fail(`${label} bg/surface must be a colour`);
  }
  const bgRgb = bg;
  const surfaceRgb = surface;

  for (const token of textTokens) {
    const value = theme.colors[token];
    assert.isDefined(value, `${label} --${token} must exist`);
    const fg = toRgb(value ?? "", bgRgb);
    if (fg === null) {
      assert.fail(`${label} --${token} must be a colour`);
    }
    const fgRgb = fg;
    results.push(
      [`${label} --${token} on bg`, contrast(fgRgb, bgRgb)],
      [`${label} --${token} on surface`, contrast(fgRgb, surfaceRgb)]
    );

    const surfaceName = `${token}-surface`;
    const surfaceValue = theme.surfaces[surfaceName];
    if (surfaceValue !== undefined) {
      const own = toRgb(surfaceValue, bgRgb);
      if (own !== null) {
        results.push([
          `${label} --${token} on --${surfaceName}`,
          contrast(fgRgb, own),
        ]);
      }
    }
  }
  return results;
};

it("every text token meets WCAG AA against every surface it is painted on", () => {
  const results = [...checkTheme(light, "light"), ...checkTheme(dark, "dark")];
  const failing = results.filter(([, ratio]) => ratio < AA);
  const report = failing
    .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`)
    .join("\n");
  assert.deepEqual(failing, [], `pairs under ${AA}:1:\n${report}`);
});
