import { DateTime, Schema } from "effect";

export const optional = Schema.optionalKey;
export const Text = Schema.String;
export const Strings = Schema.Record(Text, Text);
export const Metadata = Schema.Struct({
  annotations: optional(Strings),
  labels: optional(Strings),
  name: Text,
  namespace: optional(Text),
  ownerReferences: optional(
    Schema.Array(Schema.Struct({ kind: Text, name: Text }))
  ),
});

export const iso = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis));
