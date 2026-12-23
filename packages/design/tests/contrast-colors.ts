import { assert } from "vitest";

type Rgb = readonly [number, number, number];
export type Tokens = Readonly<Record<string, string>>;

interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
  readonly alpha: number;
}

const numeric = (value: string): number =>
  value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);

const transparent: Oklch = { l: 0, c: 0, h: 0, alpha: 0 };

const mix = (a: Oklch, b: Oklch, weightA: number, weightB: number): Oklch => {
  const total = weightA + weightB;
  const weightedA = (weightA / total) * a.alpha;
  const weightedB = (weightB / total) * b.alpha;
  const alpha = weightedA + weightedB;
  if (alpha === 0) {
    return transparent;
  }
  const fromHue = a.c === 0 ? b.h : a.h;
  const toHue = b.c === 0 ? fromHue : b.h;
  const delta = ((toHue - fromHue + 540) % 360) - 180;
  // CSS premultiplies lightness and chroma, but not hue.
  return {
    l: (a.l * weightedA + b.l * weightedB) / alpha,
    c: (a.c * weightedA + b.c * weightedB) / alpha,
    h: fromHue + delta * (weightB / total),
    alpha: total < 1 ? alpha * total : alpha,
  };
};

const REFERENCE = /^var\(--(?<name>[\w-]+)\)$/u;
const OKLCH =
  /^oklch\(\s*(?<l>[\d.]+%?)\s+(?<c>[\d.]+)\s+(?<h>-?[\d.]+)(?:\s*\/\s*(?<alpha>[\d.]+%?))?\s*\)$/u;
const MIX = /^color-mix\(\s*in oklch\s*,\s*(?<expression>[\s\S]+)\)$/u;
const WEIGHT = /\s+(?<weight>[\d.]+%)$/u;

const mixStops = (expression: string): readonly [string, string] => {
  let depth = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
    } else if (character === "," && depth === 0) {
      return [
        expression.slice(0, index).trim(),
        expression.slice(index + 1).trim(),
      ];
    }
  }
  return assert.fail(`Missing mix stop: ${expression}`);
};

const readWeight = (stop: string): number | undefined => {
  const weight = WEIGHT.exec(stop)?.groups?.weight;
  return weight === undefined ? undefined : numeric(weight);
};

const weightsFor = (left: string, right: string): readonly [number, number] => {
  const a = readWeight(left);
  const b = readWeight(right);
  const weightA = a ?? (b === undefined ? 0.5 : 1 - b);
  const weightB = b ?? (a === undefined ? 0.5 : 1 - a);
  assert.isAbove(weightA + weightB, 0, "Mix weights must not both be zero");
  for (const weight of [weightA, weightB]) {
    assert.isAtLeast(weight, 0);
    assert.isAtMost(weight, 1);
  }
  return [weightA, weightB];
};

const readReference = (
  tokens: Tokens,
  name: string,
  seen: readonly string[]
): Oklch => {
  assert.isFalse(seen.includes(name), `Cyclic token reference: --${name}`);
  const referenced = tokens[name];
  if (referenced === undefined) {
    return assert.fail(`Missing color token: --${name}`);
  }
  return readColor(tokens, referenced, [...seen, name]);
};

export const readColor = (
  tokens: Tokens,
  value: string,
  seen: readonly string[] = []
): Oklch => {
  const name = REFERENCE.exec(value)?.groups?.name;
  if (name !== undefined) {
    return readReference(tokens, name, seen);
  }
  if (value === "transparent") {
    return transparent;
  }
  const literal = OKLCH.exec(value)?.groups;
  if (literal !== undefined) {
    const { l, c, h, alpha = "1" } = literal;
    return {
      l: numeric(l ?? ""),
      c: Number(c),
      h: Number(h),
      alpha: numeric(alpha),
    };
  }
  const expression = MIX.exec(value)?.groups?.expression;
  if (expression === undefined) {
    return assert.fail(`Unsupported contrast color: "${value}"`);
  }
  const [left, right] = mixStops(expression);
  const [weightA, weightB] = weightsFor(left, right);
  return mix(
    readColor(tokens, left.replace(WEIGHT, ""), seen),
    readColor(tokens, right.replace(WEIGHT, ""), seen),
    weightA,
    weightB
  );
};

const encode = (linear: number): number => {
  if (linear <= 0 || linear >= 1) {
    return linear <= 0 ? 0 : 1;
  }
  const channel = linear;
  return channel <= 0.0031308
    ? 12.92 * channel
    : 1.055 * channel ** (1 / 2.4) - 0.055;
};

// Convert OKLCH through OKLab to linear sRGB before clipping to the sRGB gamut.
const toSrgb = ({ l, c, h }: Oklch): Rgb => {
  const radians = (h * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);
  const first = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const second = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const third = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    encode(4.0767416621 * first - 3.3077115913 * second + 0.2309699292 * third),
    encode(
      -1.2684380046 * first + 2.6097574011 * second - 0.3413193965 * third
    ),
    encode(-0.0041960863 * first - 0.7034186147 * second + 1.707614701 * third),
  ];
};

export const paint = (color: Oklch, over: Rgb): Rgb => {
  const [r, g, b] = toSrgb(color);
  const { alpha } = color;
  return [
    r * alpha + over[0] * (1 - alpha),
    g * alpha + over[1] * (1 - alpha),
    b * alpha + over[2] * (1 - alpha),
  ];
};

const linearize = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const luminance = (rgb: Rgb): number =>
  0.2126 * linearize(rgb[0]) +
  0.7152 * linearize(rgb[1]) +
  0.0722 * linearize(rgb[2]);

export const contrast = (a: Rgb, b: Rgb): number => {
  const first = luminance(a);
  const second = luminance(b);
  const hi = Math.max(first, second);
  const lo = Math.min(first, second);
  return (hi + 0.05) / (lo + 0.05);
};
