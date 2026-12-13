import { Data, Schema } from "effect";

// Every refusal the migration can make. The kinds are separate because the
// operator acts on them differently: a mount problem is fixed before copying,
// a writer must be stopped, and a checksum difference means the copy is not
// evidence. The old script surfaced these as RuntimeError text; callers here
// read the kind and the message is for the human at the console.
export const MigrationErrorKinds = Schema.Literals([
  "mount",
  "config",
  "source",
  "destination",
  "writers",
  "rsync",
  "verify",
  "audit",
  "proc",
  "io",
  "path",
]);
export type MigrationErrorKind = typeof MigrationErrorKinds.Type;

export class MigrationError extends Data.TaggedError("MigrationError")<{
  readonly kind: MigrationErrorKind;
  readonly message: string;
}> {}

export const migrationError = (
  kind: MigrationErrorKind,
  message: string
): MigrationError => new MigrationError({ kind, message });

export const isMigrationError = (value: unknown): value is MigrationError =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === "MigrationError";
