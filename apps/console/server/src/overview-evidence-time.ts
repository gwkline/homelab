import { DateTime, Option } from "effect";

export const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
export const epoch = (value: string) =>
  Option.match(DateTime.make(value), {
    onNone: () => Number.NaN,
    onSome: DateTime.toEpochMillis,
  });
