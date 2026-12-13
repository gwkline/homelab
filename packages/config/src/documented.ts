import { ConfigProvider, Data, Schema } from "effect";

// One environment variable an app's Config reads. `fallback` is the value the
// app runs with when the variable is absent, exactly as the provider holds it
// (a string); null means absence carries meaning instead of a default, such as
// an unconfigured token. Keeping it here rather than in prose means the test
// can compare the documentation with the values the running Config produces.
export const Variable = Schema.Struct({
  fallback: Schema.NullOr(Schema.String),
  name: Schema.NonEmptyString,
  purpose: Schema.NonEmptyString,
  required: Schema.Boolean,
  secret: Schema.Boolean,
});
export type Variable = typeof Variable.Type;

// Why each documentation failure exists: an undocumented read is a variable
// nobody can provision; a stale entry is documentation for a variable the app
// no longer reads; a duplicate entry means two people described it differently;
// a malformed entry contradicts itself (a required variable with a fallback, or
// a secret with a documented value).
export type DocumentationKind =
  | "duplicate"
  | "malformed"
  | "stale"
  | "undocumented";

export class ConfigDocumentationError extends Data.TaggedError(
  "ConfigDocumentationError"
)<{
  readonly kind: DocumentationKind;
  readonly variable: string;
  readonly detail: string;
}> {}

const documentationError = (
  kind: DocumentationKind,
  variable: string,
  detail: string
): ConfigDocumentationError =>
  new ConfigDocumentationError({ detail, kind, variable });

// The requested names are what the app's Config actually asked the provider
// for, not a hand-kept second list, so a read without a doc and a doc without a
// read both fail instead of drifting apart quietly.
export const auditDocumentation = (
  variables: readonly Variable[],
  requested: readonly string[]
): readonly ConfigDocumentationError[] => {
  const errors: ConfigDocumentationError[] = [];
  const documented = new Set<string>();
  for (const variable of variables) {
    if (documented.has(variable.name)) {
      errors.push(
        documentationError(
          "duplicate",
          variable.name,
          "described more than once"
        )
      );
    }
    documented.add(variable.name);
    if (variable.required && variable.fallback !== null) {
      errors.push(
        documentationError(
          "malformed",
          variable.name,
          "required, so it cannot also have a fallback"
        )
      );
    }
    if (variable.secret && variable.fallback !== null) {
      errors.push(
        documentationError(
          "malformed",
          variable.name,
          "secret, so a documented fallback value would leak it"
        )
      );
    }
  }
  const read = new Set(requested);
  for (const name of read) {
    if (!documented.has(name)) {
      errors.push(
        documentationError(
          "undocumented",
          name,
          "read by the Config but missing from the catalogue"
        )
      );
    }
  }
  for (const name of documented) {
    if (!read.has(name)) {
      errors.push(
        documentationError(
          "stale",
          name,
          "documented but no longer read by the Config"
        )
      );
    }
  }
  return errors;
};

// A provider that records every key a Config asks for while answering from a
// fake environment. The live layer is exercised through this in the tests, so
// the audit sees the real read set rather than a list that mirrors itself.
export const recordingProvider = (
  env: Readonly<Record<string, string | undefined>>
): {
  readonly provider: ConfigProvider.ConfigProvider;
  readonly requested: () => readonly string[];
} => {
  const requested: string[] = [];
  const base = ConfigProvider.fromEnvRecord(env);
  const provider = ConfigProvider.make((path) => {
    requested.push(path.map(String).join("_"));
    return base.load(path);
  });
  return { provider, requested: () => requested };
};
