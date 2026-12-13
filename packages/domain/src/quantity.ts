import {
  Effect,
  Option,
  Result,
  Schema,
  SchemaGetter,
  SchemaIssue,
} from "effect";

// Kubernetes quantities are a scalar string, not a struct: "[+-]?number"
// with a binary, decimal or exponent suffix. The full grammar is kept here
// so every boundary that reads a capacity agrees on what the API accepts.
// The decoded shape preserves the exact spelling of each part because the
// encoder must return the byte-for-byte string the API sent; a quantity
// that has been rounded or re-suffixed is a different string.

// The sign is part of the grammar (Kubernetes' parse accepts it), though a
// resource request must not be negative. It is enumerated because there are
// exactly three spellings.
export const QuantitySign = Schema.Literals(["", "+", "-"]);
export type QuantitySign = typeof QuantitySign.Type;

// Binary suffixes are powers of two; the API defines exactly these six.
export const QuantityBinarySuffix = Schema.Literals([
  "Ki",
  "Mi",
  "Gi",
  "Ti",
  "Pi",
  "Ei",
]);
export type QuantityBinarySuffix = typeof QuantityBinarySuffix.Type;

// Decimal suffixes are powers of ten, plus the three sub-unit prefixes. The
// empty string is the suffix of a bare number and is listed explicitly so
// the set is closed.
export const QuantityDecimalSuffix = Schema.Literals([
  "n",
  "u",
  "m",
  "",
  "k",
  "M",
  "G",
  "T",
  "P",
  "E",
]);
export type QuantityDecimalSuffix = typeof QuantityDecimalSuffix.Type;

// The exponent form writes its own base letter, an optional sign and a
// run of digits. None of those is a fixed enumeration (the digits are
// unbounded), so each field is modelled and validated on its own.
export const QuantityExponentMarker = Schema.Literals(["e", "E"]);
export type QuantityExponentMarker = typeof QuantityExponentMarker.Type;

export const QuantityExponentSign = Schema.Literals(["", "+", "-"]);
export type QuantityExponentSign = typeof QuantityExponentSign.Type;

const QuantityExponentDigits = Schema.String.check(
  Schema.isPattern(/^\d+$/u, { message: "a run of decimal digits" })
);

export const QuantityUnit = Schema.TaggedUnion({
  Binary: { suffix: QuantityBinarySuffix },
  Decimal: { suffix: QuantityDecimalSuffix },
  Exponent: {
    digits: QuantityExponentDigits,
    marker: QuantityExponentMarker,
    sign: QuantityExponentSign,
  },
});
export type QuantityUnit = typeof QuantityUnit.Type;

// The decimal literal, without its sign or suffix. A number is either
// digits with an optional fraction, or a fraction without a leading digit;
// Kubernetes' own parser accepts a trailing dot, so "1." stays valid.
const QuantityValue = Schema.String.check(
  Schema.isPattern(/^(?:\d+(?:\.\d*)?|\.\d+)$/u, {
    message: "a decimal number",
  })
);

// The decoded quantity: the exact spelling of the sign, number and suffix.
// Splitting them lets a consumer read the unit without re-parsing, while
// the encoder can rebuild the original string exactly.
export const QuantityParts = Schema.Struct({
  sign: QuantitySign,
  unit: QuantityUnit,
  value: QuantityValue,
});
export type QuantityParts = typeof QuantityParts.Type;

const QUANTITY =
  /^(?<sign>[+-]?)(?<value>\d+(?:\.\d*)?|\.\d+)(?<suffix>Ki|Mi|Gi|Ti|Pi|Ei|[numkMGTPE]|[eE][+-]?\d+)?$/u;
const EXPONENT = /^(?<marker>[eE])(?<sign>[+-]?)(?<digits>\d+)$/u;

const asBinarySuffix = Schema.decodeUnknownOption(QuantityBinarySuffix);
const asDecimalSuffix = Schema.decodeUnknownOption(QuantityDecimalSuffix);

const quantitySignFromText = (text: string): Option.Option<QuantitySign> => {
  switch (text) {
    case "": {
      return Option.some("");
    }
    case "+": {
      return Option.some("+");
    }
    case "-": {
      return Option.some("-");
    }
    default: {
      return Option.none();
    }
  }
};

const exponentUnit = (suffix: string): Option.Option<QuantityUnit> => {
  const match = EXPONENT.exec(suffix);
  if (match === null) {
    return Option.none();
  }
  const { groups } = match;
  const marker = groups?.marker ?? "";
  const sign = groups?.sign ?? "";
  if (
    (marker !== "e" && marker !== "E") ||
    (sign !== "" && sign !== "+" && sign !== "-")
  ) {
    return Option.none();
  }
  return Option.some({
    _tag: "Exponent",
    digits: groups?.digits ?? "",
    marker,
    sign,
  });
};

const quantityUnitFromSuffix = (
  suffix: string
): Option.Option<QuantityUnit> => {
  const binary = asBinarySuffix(suffix);
  if (Option.isSome(binary)) {
    return Option.some({ _tag: "Binary", suffix: binary.value });
  }
  const decimal = asDecimalSuffix(suffix);
  if (Option.isSome(decimal)) {
    return Option.some({ _tag: "Decimal", suffix: decimal.value });
  }
  return exponentUnit(suffix);
};

const parseQuantityText = (text: string): Option.Option<QuantityParts> => {
  const match = QUANTITY.exec(text);
  if (match === null) {
    return Option.none();
  }
  const { groups } = match;
  const sign = quantitySignFromText(groups?.sign ?? "");
  const unit = quantityUnitFromSuffix(groups?.suffix ?? "");
  if (Option.isNone(sign) || Option.isNone(unit)) {
    return Option.none();
  }
  return Option.some({
    sign: sign.value,
    unit: unit.value,
    value: groups?.value ?? "",
  });
};

const formatQuantityParts = (parts: QuantityParts): string => {
  const { unit } = parts;
  const suffix =
    unit._tag === "Exponent"
      ? `${unit.marker}${unit.sign}${unit.digits}`
      : unit.suffix;
  return `${parts.sign}${parts.value}${suffix}`;
};

// The grammar is the schema: decode validates the whole string and hands
// back its parts, encode rebuilds the same string. A string the grammar
// rejects is a schema issue, never a zero or a clamped number.
export const Quantity = Schema.String.pipe(
  Schema.decodeTo(QuantityParts, {
    decode: SchemaGetter.transformEffect((text, options) =>
      Effect.fromOption(
        parseQuantityText(text),
        () =>
          new SchemaIssue.InvalidValue(
            { message: "a Kubernetes quantity" },
            text,
            options
          )
      )
    ),
    encode: SchemaGetter.transform(formatQuantityParts),
  })
);
export type Quantity = typeof Quantity.Type;

const binaryFactor: Record<QuantityBinarySuffix, number> = {
  Ei: 1_152_921_504_606_846_976,
  Gi: 1_073_741_824,
  Ki: 1024,
  Mi: 1_048_576,
  Pi: 1_125_899_906_842_624,
  Ti: 1_099_511_627_776,
};

const decimalFactor: Record<QuantityDecimalSuffix, number> = {
  "": 1,
  E: 1e18,
  G: 1e9,
  M: 1e6,
  P: 1e15,
  T: 1e12,
  k: 1000,
  m: 1e-3,
  n: 1e-9,
  u: 1e-6,
};

const unitFactor = (unit: QuantityUnit): number => {
  if (unit._tag === "Binary") {
    return binaryFactor[unit.suffix];
  }
  if (unit._tag === "Decimal") {
    return decimalFactor[unit.suffix];
  }
  return 10 ** Number(`${unit.sign}${unit.digits}`);
};

// The quantity in base units: cores for CPU, bytes for memory. Arithmetic
// is IEEE-754, the same as every other number the panel holds, so a value
// beyond a double's precision is rounded by the platform rather than by a
// clamp here.
export const quantityToNumber = (parts: QuantityParts): number => {
  const magnitude = Number(parts.value) * unitFactor(parts.unit);
  return parts.sign === "-" ? -magnitude : magnitude;
};

const decodeQuantity = Schema.decodeUnknownResult(Quantity);

// The k8s machine projection still reads capacities as numbers through
// these two names. They now share the full grammar; a malformed quantity
// is NaN, which Machine's Schema.Finite rejects, instead of the invented
// zero the partial parser returned.
const quantityTextToNumber = (raw: string): number =>
  Result.match(decodeQuantity(raw), {
    onFailure: () => Number.NaN,
    onSuccess: quantityToNumber,
  });

export const parseCpuQuantity = (raw: string): number =>
  quantityTextToNumber(raw);

export const parseMemoryQuantity = (raw: string): number =>
  quantityTextToNumber(raw);
