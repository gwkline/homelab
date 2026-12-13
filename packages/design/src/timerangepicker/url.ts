// The TimeRangePicker's URL codec, following the DataTable URL codec's
// conventions: pure encode/decode, no router or location access, a
// namespaced key, and decode that refuses anything it did not write.
//
// A preset range travels as its token alone, because the label and span
// already live in the caller's preset list; decode rehydrates them from
// that list and refuses a token it does not know. A custom range travels
// as the two strings the user typed, round-trip exact through the same
// percent-triplet alphabet.
import type { TimeRange, TimeRangePreset } from "./model.ts";

const VERSION = "v1";
const SEGMENT = ";";
const LIST = ",";
// The unreserved set an encoder may leave literal; everything else —
// including our own separators and `%` — travels as a percent triplet.
const UNRESERVED = /^[A-Za-z0-9\-_.!~*'()]$/u;
const HEX = /^[0-9A-Fa-f]{2}$/u;
const KNOWN = new Set(["custom", "key", "preset"]);

const TEXT_ENCODER = new TextEncoder();
// Non-fatal: decodeToken proves the bytes were valid UTF-8 by re-encoding
// them, so the decoder can never substitute a replacement character and
// call a malformed value a reading.
const TEXT_DECODER = new TextDecoder();

const encodeToken = (text: string): string => {
  const bytes = TEXT_ENCODER.encode(text);
  let out = "";
  for (const byte of bytes) {
    const char = String.fromCodePoint(byte);
    out +=
      byte < 0x80 && UNRESERVED.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
};

const encodeList = (tokens: readonly string[]): string =>
  tokens.map(encodeToken).join(LIST);

// null rather than an exception: the caller treats any unreadable token as
// a foreign value and falls back to its defaults.
const decodeToken = (text: string): string | null => {
  const bytes: number[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === "%") {
      const hex = text.slice(index + 1, index + 3);
      if (!HEX.test(hex)) {
        return null;
      }
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
    } else if (UNRESERVED.test(char)) {
      bytes.push(char.codePointAt(0) ?? 0);
      index += 1;
    } else {
      return null;
    }
  }
  const decoded = TEXT_DECODER.decode(Uint8Array.from(bytes));
  const roundTrip = TEXT_ENCODER.encode(decoded);
  if (roundTrip.length !== bytes.length) {
    return null;
  }
  for (let byteIndex = 0; byteIndex < roundTrip.length; byteIndex += 1) {
    if (roundTrip[byteIndex] !== bytes[byteIndex]) {
      return null;
    }
  }
  return decoded;
};

const decodeList = (raw: string): readonly string[] | null => {
  if (raw === "") {
    return [];
  }
  const tokens: string[] = [];
  for (const part of raw.split(LIST)) {
    const token = decodeToken(part);
    if (token === null) {
      return null;
    }
    tokens.push(token);
  }
  return tokens;
};

interface Parsed {
  readonly custom: readonly string[] | undefined;
  readonly key: string;
  readonly preset: readonly string[] | undefined;
}

type Fields = Map<string, readonly string[]>;

// One field each for key, preset and custom; a duplicate, an unknown name
// or a broken segment is foreign shape, not a value to merge.
const parse = (value: string): Parsed | null => {
  const segments = value.split(SEGMENT);
  if (segments[0] !== VERSION) {
    return null;
  }
  const fields: Fields = new Map();
  for (const segment of segments.slice(1)) {
    const split = segment.indexOf("=");
    if (split <= 0) {
      return null;
    }
    const name = segment.slice(0, split);
    if (!KNOWN.has(name)) {
      return null;
    }
    const tokens = decodeList(segment.slice(split + 1));
    if (tokens === null || fields.has(name)) {
      return null;
    }
    fields.set(name, tokens);
  }
  const key = fields.get("key");
  if (key === undefined || key.length !== 1) {
    return null;
  }
  const custom = fields.get("custom");
  const preset = fields.get("preset");
  if (preset !== undefined && custom !== undefined) {
    return null;
  }
  return {
    custom,
    key: key[0] ?? "",
    preset,
  };
};

export interface TimeRangeUrlConfig {
  readonly key: string;
  readonly presets: readonly TimeRangePreset[];
}

export const encodeTimeRangeUrl = (
  config: TimeRangeUrlConfig,
  range: TimeRange
): string => {
  const body =
    range.kind === "preset"
      ? `preset=${encodeToken(range.value)}`
      : `custom=${encodeList([range.start, range.end])}`;
  return [VERSION, `key=${encodeToken(config.key)}`, body].join(SEGMENT);
};

const presetOf = (
  config: TimeRangeUrlConfig,
  token: string
): TimeRange | null => {
  const preset = config.presets.find((entry) => entry.value === token);
  return preset === undefined
    ? null
    : {
        kind: "preset",
        label: preset.label,
        spanMs: preset.spanMs,
        value: preset.value,
      };
};

// A missing value is the caller's fallback; anything foreign-shaped —
// another key, an unknown version, an unknown preset token, a custom span
// missing a side or a broken percent triplet — is the fallback too. The
// codec never throws.
export const decodeTimeRangeUrl = (
  config: TimeRangeUrlConfig,
  value: string | undefined,
  fallback: TimeRange
): TimeRange => {
  if (value === undefined || value === "") {
    return fallback;
  }
  const parsed = parse(value);
  if (parsed === null || parsed.key !== config.key) {
    return fallback;
  }
  if (parsed.preset !== undefined) {
    const [token] = parsed.preset;
    if (parsed.preset.length !== 1 || token === undefined) {
      return fallback;
    }
    return presetOf(config, token) ?? fallback;
  }
  if (parsed.custom !== undefined) {
    const [start, end] = parsed.custom;
    if (
      parsed.custom.length !== 2 ||
      start === undefined ||
      end === undefined ||
      start === "" ||
      end === ""
    ) {
      return fallback;
    }
    return { end, kind: "custom", start };
  }
  return fallback;
};
