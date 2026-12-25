import { Config, Schema } from "effect";

export const onlyKindsConfig = Config.Array(
  Schema.Trim.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9]*$/u)),
  "APPS_ONLY_KINDS"
).pipe(Config.withDefault(null));
