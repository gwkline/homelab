import { Data } from "effect";
import type { Config } from "effect";

// Loading an app's settings can fail in two distinct ways, and the console
// treats them differently: a source failure is the provider being unreadable
// (a Secret mount, a missing file) and retrying or fixing the mount helps; an
// invalid value is present but wrong and retrying cannot change it. Keeping
// the kinds apart lets the startup report say which one it is instead of one
// generic "config error".
export class AppConfigError extends Data.TaggedError("AppConfigError")<{
  readonly app: "console";
  readonly kind: "source" | "invalid";
  readonly message: string;
}> {}

// A Config.ConfigError wraps either a provider SourceError or a schema
// failure; the tag is the only reliable discriminator, so the message is
// carried through rather than re-worded.
export const consoleConfigError = (cause: Config.ConfigError): AppConfigError =>
  new AppConfigError({
    app: "console",
    kind: cause.cause._tag === "SourceError" ? "source" : "invalid",
    message: cause.message,
  });
