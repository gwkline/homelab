import { Schema } from "effect";

// The three ways the maintenance procedure invokes the copy. Precopy may race
// a live writer and never deletes; final requires the writer stopped and keeps
// the files it removes; verify is a dry run that must print nothing at all.
export const MigrationModes = Schema.Literals(["precopy", "final", "verify"]);
export type MigrationMode = typeof MigrationModes.Type;

const PathString = Schema.String;

// One old local-PV directory and the new path it must be copied to. The source
// and destination are plain strings here because they are decoded from the
// private JSON config at the file boundary; path interpretation stays in the
// filesystem helpers where symlinks and the verified mount are considered.
export const VolumeSchema = Schema.Struct({
  destination: PathString,
  source: PathString,
});
export type Volume = typeof VolumeSchema.Type;

// The private config the operator writes. `uuid` is compared with what findmnt
// reports for `mount`; an empty value therefore cannot match and fails closed.
export const MigrationConfigSchema = Schema.Struct({
  mount: PathString,
  uuid: PathString,
  volumes: Schema.Array(VolumeSchema),
});
export type MigrationConfig = typeof MigrationConfigSchema.Type;

// mounted() and validate() only need the mount identity, so the writer check
// and the tests can name exactly the fields they use without inventing a
// volume list the call never reads.
export interface MountConfig {
  readonly mount: string;
  readonly uuid: string;
}

export interface WriterConfig {
  readonly volumes: readonly { readonly source: string }[];
}
