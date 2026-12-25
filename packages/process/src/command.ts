import { Schema } from "effect";

// The three command-line tools the console and the factory are allowed to
// run. A literal, not a free string: the process boundary is exactly the
// surface the deployment has admitted, not an arbitrary shell.
export const Command = Schema.Literals(["git", "kubectl", "gh"]);
export type Command = typeof Command.Type;

// Defaults are policy, not a reading from a boundary: they bound a hung
// child and keep an unbounded producer from exhausting memory. Callers may
// raise them per invocation when a command legitimately needs more.
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// One invocation. `env` is ordinary configuration; `secrets` is the only
// channel a credential may travel through. The service rejects a secret
// value found in argv instead of running it, so a token can never appear in
// `ps` or in the child's own process listing.
export const CommandSpec = Schema.Struct({
  args: Schema.Array(Schema.String),
  command: Command,
  cwd: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  maxOutputBytes: Schema.optional(Schema.Finite),
  preserveStdoutBytes: Schema.optionalKey(Schema.Boolean),
  secrets: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  stdin: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Finite),
});
export type CommandSpec = typeof CommandSpec.Type;

// What a finished child answers. Any exit code is a result, because git
// exits 1 for "the diff is not empty" and callers must read that rather than
// have it thrown away. Output past the limit is an error, never silently
// shortened: absent data must stay absent.
export const CommandResult = Schema.Struct({
  command: Command,
  exitCode: Schema.Int,
  stderr: Schema.String,
  stdout: Schema.String,
  stdoutBytes: Schema.optionalKey(Schema.Uint8Array),
});
export type CommandResult = typeof CommandResult.Type;
