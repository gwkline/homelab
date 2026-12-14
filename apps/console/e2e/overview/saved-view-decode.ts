import { Option, Schema } from "effect";

const SavedView = Schema.Struct({
  name: Schema.String,
  query: Schema.Record(Schema.String, Schema.String),
  scope: Schema.String,
});

export const decodeSavedViews = (raw: string | null) =>
  raw === null
    ? []
    : Option.getOrElse(
        Schema.decodeOption(Schema.fromJsonString(Schema.Array(SavedView)))(
          raw
        ),
        () => [] as const
      );
