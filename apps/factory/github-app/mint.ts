// CLI: mint a short-lived GitHub App installation token and write it to
// `--out FILE` (mode 0600) or, only when asked, `--stdout`. Only the expiry is
// ever logged.
//
//   GITHUB_APP_ID=123456 \
//   GITHUB_APP_INSTALLATION_ID=7890 \
//   GITHUB_APP_PRIVATE_KEY_FILE=./app.pem \
//   node mint.ts --permissions contents:read,issues:read --out /tmp/gh-token
//
// Environment:
//   GITHUB_APP_ID                 numeric App ID (required)
//   GITHUB_APP_INSTALLATION_ID    numeric installation ID (required)
//   GITHUB_APP_PRIVATE_KEY_FILE   path to the PEM private key (preferred)
//   GITHUB_APP_PRIVATE_KEY        PEM inline, `\n` escapes allowed
//   GITHUB_API_BASE               override for tests / GHES
// Exit codes: 0 minted · 78 configuration/usage · 1 exchange failure
import { chmod, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import {
  Config,
  ConfigProvider,
  Console,
  Data,
  Effect,
  Result,
  Schema,
  SchemaGetter,
} from "effect";

import { createTokenService, PermissionLevelSchema } from "./token-service.ts";
import type {
  PermissionRequest,
  TokenServiceOptions,
} from "./token-service.ts";

const CONFIG_EXIT = 78;
const EXCHANGE_EXIT = 1;

// A failure the CLI can describe safely is printed with its own message. The
// exchange and file adapters cannot prove a thrown detail is secret-free, so
// they collapse to this fixed line instead of echoing the cause.
const EXCHANGE_FAILED =
  "token exchange failed (HTTP/network error; no details logged)";

// The three ways this CLI can fail, kept apart because the caller's exit code
// depends on which one it is: bad usage/config is EX_CONFIG, a failed exchange
// is a plain failure.
const ErrorKinds = Schema.Literals(["usage", "config", "exchange"]);
type ErrorKind = typeof ErrorKinds.Type;

class MintError extends Data.TaggedError("MintError")<{
  readonly kind: ErrorKind;
  readonly message: string;
  readonly exitCode: number;
}> {}

const mintError = (kind: ErrorKind, message: string): MintError =>
  new MintError({
    exitCode: kind === "exchange" ? EXCHANGE_EXIT : CONFIG_EXIT,
    kind,
    message,
  });

/** Normalizes a PEM private key (inline values may carry `\n` escapes). */
export const normalizePrivateKeyPem = (value: string): string =>
  value.includes("\n") ? value : value.replaceAll("\\n", "\n");

const invalidPermission = (part: string): MintError =>
  mintError(
    "usage",
    `invalid --permissions entry '${part}' (expected name:read|name:write)`
  );

// The permission level is GitHub's own two-value enumeration, already
// declared by the token service; decoding through it stops a typo from
// reaching the request body.
const decodePermissionLevel = Schema.decodeUnknownResult(PermissionLevelSchema);

const decodePermissionSpec = (
  spec: string
): Result.Result<PermissionRequest, MintError> => {
  const request: PermissionRequest = {};
  for (const part of spec
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)) {
    const [name, level] = part.split(":").map((entry) => entry.trim());
    if (!name) {
      return Result.fail(invalidPermission(part));
    }
    const decoded = decodePermissionLevel(level);
    if (Result.isFailure(decoded)) {
      return Result.fail(invalidPermission(part));
    }
    if (name in request) {
      return Result.fail(
        mintError(
          "usage",
          `duplicate --permissions entry '${name}' (GitHub grants one level per permission)`
        )
      );
    }
    request[name] = decoded.success;
  }
  if (Object.keys(request).length === 0) {
    return Result.fail(mintError("usage", "empty --permissions value"));
  }
  return Result.succeed(request);
};

// The synchronous wrapper stays for the token-service test and any caller that
// parses a spec outside an Effect. The CLI decodes through
// `decodePermissionSpec`, so only this adapter throws.
export const parsePermissionSpec = (spec: string): PermissionRequest =>
  Result.getOrThrow(decodePermissionSpec(spec));

interface CliArgs {
  readonly outFile: string | null;
  readonly permissions: PermissionRequest | undefined;
  readonly stdout: boolean;
}

const parseArgs = (
  argv: readonly string[]
): Result.Result<CliArgs, MintError> => {
  let outFile: string | null = null;
  let stdout = false;
  let permissions: PermissionRequest | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      const value = argv[i + 1];
      if (!value) {
        return Result.fail(mintError("usage", "--out requires a file path"));
      }
      outFile = value;
      i += 1;
    } else if (arg === "--stdout") {
      stdout = true;
    } else if (arg === "--permissions") {
      const value = argv[i + 1];
      if (!value) {
        return Result.fail(
          mintError("usage", "--permissions requires name:read[,name:write...]")
        );
      }
      const decoded = decodePermissionSpec(value);
      if (Result.isFailure(decoded)) {
        return Result.fail(decoded.failure);
      }
      permissions = decoded.success;
      i += 1;
    } else {
      return Result.fail(mintError("usage", `unknown argument '${arg}'`));
    }
  }
  if (outFile === null && !stdout) {
    return Result.fail(
      mintError(
        "usage",
        "refusing to print the token by default: pass --out FILE (mode 0600) or --stdout"
      )
    );
  }
  return Result.succeed({ outFile, permissions, stdout });
};

// An empty value is an absent one; the deployment supplies values verbatim, so
// presence is decided without trimming. Only the PEM contents are trimmed below.
const absentIfEmpty = Schema.String.pipe(
  Schema.decodeTo(Schema.NullOr(Schema.NonEmptyString), {
    decode: SchemaGetter.transform((raw: string) =>
      raw.length === 0 ? null : raw
    ),
    encode: SchemaGetter.transform((value: string | null) => value ?? ""),
  })
);

const MintEnvSchema = Schema.Struct({
  apiBase: absentIfEmpty,
  appId: absentIfEmpty,
  installationId: absentIfEmpty,
  privateKey: absentIfEmpty,
  privateKeyFile: absentIfEmpty,
});
type MintEnv = typeof MintEnvSchema.Type;

const rawMintEnv = Config.all({
  apiBase: Config.String("GITHUB_API_BASE").pipe(Config.withDefault("")),
  appId: Config.String("GITHUB_APP_ID").pipe(Config.withDefault("")),
  installationId: Config.String("GITHUB_APP_INSTALLATION_ID").pipe(
    Config.withDefault("")
  ),
  privateKey: Config.String("GITHUB_APP_PRIVATE_KEY").pipe(
    Config.withDefault("")
  ),
  privateKeyFile: Config.String("GITHUB_APP_PRIVATE_KEY_FILE").pipe(
    Config.withDefault("")
  ),
});

const readMintEnv = (): Effect.Effect<MintEnv, MintError> =>
  rawMintEnv.pipe(
    Effect.mapError(() =>
      mintError("config", "the GitHub App environment is invalid")
    ),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(MintEnvSchema)(raw).pipe(
        Effect.mapError(() =>
          mintError("config", "the GitHub App environment is invalid")
        )
      )
    ),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv()
    )
  );

const readPrivateKey = (env: MintEnv): Effect.Effect<string, MintError> => {
  const file = env.privateKeyFile;
  if (file !== null) {
    return Effect.tryPromise({
      catch: () => mintError("exchange", EXCHANGE_FAILED),
      try: () => readFile(file, "utf-8"),
    }).pipe(Effect.map((pem) => pem.trim()));
  }
  if (env.privateKey !== null) {
    return Effect.succeed(normalizePrivateKeyPem(env.privateKey.trim()));
  }
  return Effect.fail(
    mintError(
      "config",
      "no private key: set GITHUB_APP_PRIVATE_KEY_FILE (preferred) or GITHUB_APP_PRIVATE_KEY"
    )
  );
};

const writeTokenFile = (
  outFile: string,
  token: string
): Effect.Effect<void, MintError> =>
  Effect.tryPromise({
    catch: () => mintError("exchange", EXCHANGE_FAILED),
    try: async () => {
      await writeFile(outFile, token, { mode: 0o600 });
      await chmod(outFile, 0o600);
    },
  });

export const mintInstallationToken = (
  permissions: PermissionRequest | undefined
) =>
  Effect.gen(function* mintThroughService() {
    const env = yield* readMintEnv();
    const { appId, installationId } = env;
    if (appId === null || installationId === null) {
      return yield* Effect.fail(
        mintError(
          "config",
          "GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID are required"
        )
      );
    }
    const privateKey = yield* readPrivateKey(env);
    const options: TokenServiceOptions =
      env.apiBase === null ? {} : { apiBase: env.apiBase };
    const service = yield* Effect.try({
      catch: () => mintError("exchange", EXCHANGE_FAILED),
      try: () =>
        createTokenService({ appId, installationId, privateKey }, options),
    });
    return yield* Effect.tryPromise({
      catch: () => mintError("exchange", EXCHANGE_FAILED),
      try: () => service.getToken(permissions),
    });
  });

const mintToken = (args: CliArgs): Effect.Effect<void, MintError> =>
  Effect.gen(function* writeMintedToken() {
    const minted = yield* mintInstallationToken(args.permissions);
    if (args.outFile !== null) {
      yield* writeTokenFile(args.outFile, minted.token);
      yield* Console.log(`expires_at=${minted.expiresAt.toISOString()}`);
      yield* Console.log(`written=${args.outFile}`);
      return;
    }
    yield* Console.log(minted.token);
  });

const handleFailure = (error: MintError): Effect.Effect<void> =>
  Console.error(`[mint] ${error.message}`).pipe(
    Effect.flatMap(() =>
      Effect.sync(() => {
        process.exitCode = error.exitCode;
      })
    )
  );

const main = (argv: readonly string[]): Effect.Effect<void> =>
  Effect.flatMap(Effect.fromResult(parseArgs(argv)), mintToken).pipe(
    Effect.catchTag("MintError", handleFailure)
  );

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  await Effect.runPromise(main(process.argv.slice(2)));
}
