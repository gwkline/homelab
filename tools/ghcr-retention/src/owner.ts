/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Effect, Schema } from "effect";

import type { RetentionError } from "./errors.ts";
import { retentionError } from "./errors.ts";

// A GitHub login, lowercased the way the retention script lowercased the
// remote's owner before using it in a package path and a grep pattern.
export const Owner = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u)
);
export type Owner = typeof Owner.Type;

// The owner is the second-to-last path segment of the origin URL, whether it
// arrived as git@host:owner/repo.git or https://host/owner/repo. Splitting on
// both ':' and '/' reads either form and ignores the transport.
export const ownerFromRemote = (
  remote: string
): Effect.Effect<Owner, RetentionError> => {
  const segments = remote
    .trim()
    .replace(/\.git$/u, "")
    .split(/[/:]/u);
  const candidate = segments.at(-2)?.toLowerCase();
  if (candidate === undefined || candidate.length === 0) {
    return Effect.fail(
      retentionError(
        "config",
        "cannot read the repository owner from the origin remote"
      )
    );
  }
  return Schema.decodeEffect(Owner)(candidate).pipe(
    Effect.mapError(() =>
      retentionError("config", "the repository owner is not a GitHub login")
    )
  );
};
