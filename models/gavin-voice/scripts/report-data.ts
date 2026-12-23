import { Effect, FileSystem, Predicate } from "effect";

import { ReportError } from "./report-error.ts";

export const formatFloat = (value: number): string => {
  if (!Number.isFinite(value)) {
    return String(value).toLowerCase().replace("infinity", "inf");
  }
  if (Object.is(value, -0)) {
    return "-0.0";
  }
  if (value !== 0 && (Math.abs(value) < 1e-4 || Math.abs(value) >= 1e16)) {
    const [mantissa, exponent] = value.toExponential().split("e");
    const power = Number(exponent);
    return `${mantissa}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  }
  return Number.isInteger(value) ? `${value}.0` : String(value);
};

interface Metric {
  readonly number: number;
  readonly text: string;
}

class JsonNumber implements Metric {
  readonly number: number;
  readonly text: string;

  constructor(value: number, source: string) {
    this.number = value;
    this.text = /[.eE]/u.test(source) ? formatFloat(value) : source;
    if (source === "-0") {
      this.text = "0";
    }
  }
}

// Keep the distinction between Python JSON integers and floats (5 vs. 5.0).
const parseReportJson = (text: string): unknown =>
  JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    Predicate.isNumber(value)
      ? new JsonNumber(value, context?.source ?? String(value))
      : value
  );

export const readReportJson = Effect.fnUntraced(function* readReportJson(
  path: string,
  optional = false
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(path).pipe(
    Effect.catch((error) =>
      optional && error.reason._tag === "NotFound"
        ? Effect.void
        : Effect.fail(
            new ReportError({
              message: `Cannot read ${path}: ${error.reason._tag}`,
            })
          )
    )
  );
  if (text === undefined) {
    return;
  }
  return yield* Effect.try({
    catch: () => new ReportError({ message: `Invalid JSON in ${path}` }),
    try: () => parseReportJson(text),
  });
});

export const isJsonObject = (
  value: unknown
): value is Record<string, unknown> =>
  Predicate.isObject(value) && !(value instanceof JsonNumber);

export const field = (source: unknown, ...keys: string[]): unknown => {
  let value = source;
  for (const key of keys) {
    value =
      isJsonObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return value;
};

export const metric = (value: unknown): Metric | undefined => {
  if (value === null || value === undefined) {
    return;
  }
  if (value instanceof JsonNumber) {
    return value;
  }
  if (Predicate.isBoolean(value)) {
    return { number: Number(value), text: value ? "True" : "False" };
  }
  throw new Error("Expected numeric aggregate");
};

export const writeReport = Effect.fnUntraced(function* writeReport(
  path: string,
  body: string
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(path, body).pipe(
    Effect.mapError(
      (failure) =>
        new ReportError({
          message: `Cannot write ${path}: ${failure.reason._tag}`,
        })
    )
  );
});
