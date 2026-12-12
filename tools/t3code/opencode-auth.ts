import { Data, Effect, FileSystem, Path, Schema } from "effect";

// The auth file the opencode CLI reads. `type` is a literal because opencode
// only understands the api-key shape here; anything else would be a different
// credential, not a variation of this one.
export const AuthFileSchema = Schema.Struct({
  opencode: Schema.Struct({
    key: Schema.NonEmptyString,
    type: Schema.Literals(["api"]),
  }),
});
export type AuthFile = typeof AuthFileSchema.Type;

// What the workspace install asks for. `home` is the directory the CLI reads
// `$HOME` from; `key` is absent when OPENCODE_API_KEY is unset and empty when
// it is set to nothing. Both mean "leave any interactive login alone".
export const AuthRequestSchema = Schema.Struct({
  home: Schema.NonEmptyString,
  key: Schema.optional(Schema.String),
});
export type AuthRequest = typeof AuthRequestSchema.Type;

export const AuthOutcomeSchema = Schema.Literals(["installed", "skipped"]);
export type AuthOutcome = typeof AuthOutcomeSchema.Type;

export const AuthErrorKindSchema = Schema.Literals([
  "decode",
  "directory",
  "write",
]);
export type AuthErrorKind = typeof AuthErrorKindSchema.Type;

export class OpenCodeAuthError extends Data.TaggedError("OpenCodeAuthError")<{
  readonly kind: AuthErrorKind;
  readonly message: string;
}> {}

const authError = (kind: AuthErrorKind, message: string): OpenCodeAuthError =>
  new OpenCodeAuthError({ kind, message });

// The shell helper created the file with the process umask and then chmodded
// it; setting the mode at creation and again afterwards makes the result 600
// even when the umask is permissive.
const AUTH_FILE_MODE = 0o600;

const encodeAuth = Schema.encodeEffect(Schema.fromJsonString(AuthFileSchema));

// Install the api-key shape only when a key is actually present. An absent or
// empty key is not an error: the CLI's interactive `opencode auth login` state
// may already be in place, and the environment variable is only the source of
// truth when it is set.
export const installOpencodeAuth = (
  request: AuthRequest
): Effect.Effect<
  AuthOutcome,
  OpenCodeAuthError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* installOpencodeAuthProgram() {
    const input = yield* Schema.decodeEffect(AuthRequestSchema)(request).pipe(
      Effect.mapError(() =>
        authError("decode", "the opencode auth request is invalid")
      )
    );
    if (input.key === undefined || input.key.length === 0) {
      return "skipped";
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const filePath = yield* Path.Path;
    const directory = filePath.join(input.home, ".local/share/opencode");
    const authPath = filePath.join(directory, "auth.json");
    const body = yield* encodeAuth({
      opencode: { key: input.key, type: "api" },
    }).pipe(
      Effect.mapError(() =>
        authError("decode", "the opencode auth file is invalid")
      )
    );
    yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(
        Effect.mapError(() =>
          authError("directory", "cannot create the opencode auth directory")
        )
      );
    yield* fileSystem
      .writeFileString(authPath, `${body}\n`, { mode: AUTH_FILE_MODE })
      .pipe(
        Effect.mapError(() =>
          authError("write", "cannot write the opencode auth file")
        )
      );
    // The original helper treated a failed chmod as non-fatal; the auth file
    // is still usable with wider permissions, and failing the install here
    // would be a behaviour change.
    yield* Effect.ignore(fileSystem.chmod(authPath, AUTH_FILE_MODE));
    return "installed";
  });
