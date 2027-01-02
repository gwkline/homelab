// slop: the service and the error it fails with are one contract; splitting
// the error into its own file would let callers depend on it without the
// service whose behaviour defines it.
// oxlint-disable max-classes-per-file
/**
 * The git plumbing the knowledge source is built on: clone, fetch, diff,
 * cat-file, ls-tree and rev-parse, each run through the process service.
 *
 * This module owns the command shapes and the credential boundary. A token
 * rides in `GIT_CONFIG_*` as a secret (the process service refuses it in
 * argv), `GIT_ALLOW_PROTOCOL` admits only the repository's own transport, and
 * prompts are disabled so a bad credential fails instead of hanging. Every
 * input is decoded with `Schema`, every failure is a typed `GitPlumbingError`,
 * and a non-zero exit is returned as data where git uses it as an answer.
 */

import path from "node:path";

import type { CommandResult, CommandSpec } from "@homelab/process/command";
import type { ProcessError, ProcessErrorKind } from "@homelab/process/errors";
import { Process, expectSuccess } from "@homelab/process/process";
import { Context, Data, Effect, Layer, Schema } from "effect";

// The token is a GitHub PAT; git only attaches it to URLs under this one.
export const GIT_TOKEN_URL = "https://github.com/";

// A missing key must fail rather than wait for a terminal that is not there.
export const DEFAULT_SSH_COMMAND = "ssh -oBatchMode=yes";

export const GitTransportSchema = Schema.Literals([
  "http",
  "https",
  "ssh",
  "git",
  "file",
]);
export type GitTransport = typeof GitTransportSchema.Type;

// The ways a git invocation can fail to produce a usable answer. `process`
// carries the process service's own kind so a caller can still tell a timeout
// from a spawn failure; the rest name which boundary the input failed.
export const GitPlumbingErrorKindSchema = Schema.Literals([
  "config",
  "transport",
  "answer",
  "process",
  "decode",
]);
export type GitPlumbingErrorKind = typeof GitPlumbingErrorKindSchema.Type;

export class GitPlumbingError extends Data.TaggedError("GitPlumbingError")<{
  readonly kind: GitPlumbingErrorKind;
  readonly message: string;
  readonly processKind: ProcessErrorKind | null;
}> {}

export const gitPlumbingError = (
  kind: GitPlumbingErrorKind,
  message: string,
  processKind: ProcessErrorKind | null = null
): GitPlumbingError => new GitPlumbingError({ kind, message, processKind });

const failWith = (
  kind: GitPlumbingErrorKind,
  message: string
): Effect.Effect<never, GitPlumbingError> =>
  Effect.fail(gitPlumbingError(kind, message));

const fromProcess = (error: ProcessError): GitPlumbingError =>
  gitPlumbingError("process", error.message, error.kind);

// Git's stderr can echo the remote URL. Keep only a stable reason so a
// rejected token never reaches lastError, logs, or a test assertion.
const GIT_REMOTE_FAILURES: readonly (readonly [RegExp, string])[] = [
  [
    /authentication failed|invalid username or token|could not read username|terminal prompts disabled/iu,
    "authentication failed",
  ],
  [
    /repository\b.*\bnot found|does not appear to be a git repository/iu,
    "repository not found",
  ],
  [/could not resolve host|name or service not known/iu, "DNS lookup failed"],
  [
    /failed to connect|connection timed out|network is unreachable|connection refused/iu,
    "network failed",
  ],
  [
    /ssl certificate problem|server certificate verification failed/iu,
    "TLS failed",
  ],
];

export const classifyGitRemoteFailure = (
  stderr: string,
  token?: string
): string => {
  const text =
    token === undefined || token === "" ? stderr : stderr.split(token).join("");
  for (const [pattern, reason] of GIT_REMOTE_FAILURES) {
    if (pattern.test(text)) {
      return reason;
    }
  }
  return "remote git operation failed";
};

export const isGitAuthenticationFailure = (message: string): boolean =>
  message.includes("authentication failed");

// Bounds are policy, not readings: a caller may only ask for a positive
// timeout or output cap, never a zero or negative one.
const Positive = Schema.Finite.check(Schema.isGreaterThan(0));

export const GitTokenSchema = Schema.String.check(
  Schema.isPattern(/^\S{8,512}$/u)
);

// A directory is never allowed to look like an option, and a path that git
// would read as more than one line is not a path.
const DirectorySchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[^\0\r\n]{1,4096}$/u)
);

const RepositoryUrlSchema = Schema.String.check(
  Schema.isBetweenLength(1, 2048)
);

const RevisionSchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[^\s\0]{1,256}$/u)
);

const ObjectNameSchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[^\s\0]{1,256}$/u)
);

const PathSpecSchema = Schema.String.check(
  Schema.isPattern(/^[^\0\r\n]{1,4096}$/u)
);

const RemoteSchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[A-Za-z0-9._-]{1,256}$/u)
);

const RefspecSchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[^\s\0]{1,1024}$/u)
);

const commonFields = {
  directory: DirectorySchema,
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  maxOutputBytes: Schema.optionalKey(Positive),
  repositoryUrl: RepositoryUrlSchema,
  sshCommand: Schema.optionalKey(Schema.NonEmptyString),
  timeoutMs: Schema.optionalKey(Positive),
  token: Schema.optionalKey(GitTokenSchema),
};

export const CommonOptionsSchema = Schema.Struct(commonFields);
export type CommonOptions = typeof CommonOptionsSchema.Type;

export const CloneOptionsSchema = Schema.Struct({
  ...commonFields,
  bare: Schema.optionalKey(Schema.Boolean),
  filterBlobs: Schema.optionalKey(Schema.Boolean),
});
export type CloneOptions = typeof CloneOptionsSchema.Type;

export const FetchOptionsSchema = Schema.Struct({
  ...commonFields,
  prune: Schema.optionalKey(Schema.Boolean),
  refspecs: Schema.optionalKey(Schema.Array(RefspecSchema)),
  remote: Schema.optionalKey(RemoteSchema),
});
export type FetchOptions = typeof FetchOptionsSchema.Type;

export const DiffOptionsSchema = Schema.Struct({
  ...commonFields,
  binary: Schema.optionalKey(Schema.Boolean),
  exitCode: Schema.optionalKey(Schema.Boolean),
  from: Schema.optionalKey(RevisionSchema),
  nameOnly: Schema.optionalKey(Schema.Boolean),
  paths: Schema.optionalKey(Schema.Array(PathSpecSchema)),
  to: Schema.optionalKey(RevisionSchema),
});
export type DiffOptions = typeof DiffOptionsSchema.Type;

export const CatFileTypeSchema = Schema.Literals([
  "blob",
  "commit",
  "tag",
  "tree",
]);
export type CatFileType = typeof CatFileTypeSchema.Type;

export const CatFileOptionsSchema = Schema.Struct({
  ...commonFields,
  object: ObjectNameSchema,
  pretty: Schema.optionalKey(Schema.Boolean),
  type: Schema.optionalKey(CatFileTypeSchema),
});
export type CatFileOptions = typeof CatFileOptionsSchema.Type;

export const LsTreeOptionsSchema = Schema.Struct({
  ...commonFields,
  paths: Schema.optionalKey(Schema.Array(PathSpecSchema)),
  recursive: Schema.optionalKey(Schema.Boolean),
  treeish: RevisionSchema,
});
export type LsTreeOptions = typeof LsTreeOptionsSchema.Type;

export const RevParseOptionsSchema = Schema.Struct({
  ...commonFields,
  candidate: Schema.String.check(
    Schema.isPattern(
      /^(?!-)(?:refs\/remotes\/origin\/)?[^\s\0]{1,256}(?:\^\{commit\})?$/u
    )
  ),
});
export type RevParseOptions = typeof RevParseOptionsSchema.Type;

export const GitTreeEntrySchema = Schema.Struct({
  blobHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  path: Schema.NonEmptyString,
  size: Schema.NullOr(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).check(
      Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
    )
  ),
});
export type GitTreeEntry = typeof GitTreeEntrySchema.Type;

const SUPPORTED_URL_PROTOCOLS: ReadonlySet<string> = new Set([
  "file:",
  "git:",
  "http:",
  "https:",
  "ssh:",
]);

/**
 * Accepts an https/ssh URL, an scp-style address, or an absolute local path.
 * A URL carrying a password, or an https/git username (the PAT-as-username
 * pattern), is refused because git would echo it into argv and the manifest;
 * the token has its own channel.
 */
export const normalizeRepositoryUrl = (
  raw: string
): Effect.Effect<string, GitPlumbingError> =>
  Effect.gen(function* normalize() {
    if (raw.trim().length === 0) {
      return yield* failWith("config", "the repository URL is empty");
    }
    const value = raw.trim();
    if (path.isAbsolute(value) || value.startsWith("file://")) {
      return value;
    }
    const scpMatch =
      /^(?<user>[^/@\s]+)@(?<host>[^:/\s]+):(?<repoPath>.+)$/u.exec(value);
    if (scpMatch !== null) {
      const { host, repoPath, user } = scpMatch.groups ?? {};
      if (
        user === undefined ||
        host === undefined ||
        repoPath === undefined ||
        repoPath.length === 0
      ) {
        return yield* failWith(
          "config",
          "the repository URL is not a valid scp-style address"
        );
      }
      return `ssh://${user}@${host}/${repoPath.replace(/^\/+/u, "")}`;
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return yield* failWith(
        "config",
        "the repository URL is not a valid URL or absolute local path"
      );
    }
    if (!SUPPORTED_URL_PROTOCOLS.has(parsed.protocol)) {
      return yield* failWith(
        "transport",
        `the repository URL protocol ${parsed.protocol} is not supported`
      );
    }
    if (parsed.password !== "") {
      return yield* failWith(
        "config",
        "the repository URL must not embed a password"
      );
    }
    if (
      parsed.username !== "" &&
      ["git:", "http:", "https:"].includes(parsed.protocol)
    ) {
      return yield* failWith(
        "config",
        "the repository URL must not embed a username"
      );
    }
    return value;
  });

const transportOf = (
  normalized: string
): Effect.Effect<GitTransport, GitPlumbingError> =>
  Effect.gen(function* transport() {
    if (path.isAbsolute(normalized) || normalized.startsWith("file://")) {
      return "file";
    }
    const { protocol } = new URL(normalized);
    if (protocol === "file:") {
      return "file";
    }
    if (protocol === "http:") {
      return "http";
    }
    if (protocol === "https:") {
      return "https";
    }
    if (protocol === "ssh:") {
      return "ssh";
    }
    if (protocol === "git:") {
      return "git";
    }
    return yield* failWith(
      "transport",
      `the repository URL protocol ${protocol} is not supported`
    );
  });

/** The single git transport a repository URL is allowed to use. */
export const gitTransport = (
  repositoryUrl: string
): Effect.Effect<GitTransport, GitPlumbingError> =>
  Effect.flatMap(normalizeRepositoryUrl(repositoryUrl), transportOf);

export interface GitEnvironment {
  readonly env: Record<string, string>;
  readonly secrets: Record<string, string>;
}

/**
 * The environment every git child gets. The authorization header is derived
 * from the token and travels only as a secret, so neither the token nor the
 * header appears in argv or in plain environment values.
 */
export const gitEnvironment = (
  transport: GitTransport,
  token?: string,
  sshCommand?: string,
  extra?: Record<string, string>
): GitEnvironment => {
  const env: Record<string, string> = {
    GIT_SSH_COMMAND:
      extra?.GIT_SSH_COMMAND ?? sshCommand ?? DEFAULT_SSH_COMMAND,
    ...extra,
    // The transport and prompt policy are not the caller's to widen: a
    // submodule or remote helper must not reach a protocol the repository
    // itself did not use, and a credential prompt must never hang a job.
    GIT_ALLOW_PROTOCOL: transport,
    GIT_TERMINAL_PROMPT: "0",
  };
  if (token === undefined) {
    return { env, secrets: {} };
  }
  const authorization = Buffer.from(
    `x-access-token:${token}`,
    "utf-8"
  ).toString("base64");
  return {
    env: {
      ...env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `http.${GIT_TOKEN_URL}.extraheader`,
    },
    secrets: { GIT_CONFIG_VALUE_0: `Authorization: Basic ${authorization}` },
  };
};

const LS_TREE_RECORD =
  /^(?<mode>\d{6}) (?<type>\w+) (?<sha>[0-9a-f]{40})\s+(?<size>\S+)$/u;

const LsTreeMetaSchema = Schema.Struct({
  mode: Schema.String.check(Schema.isPattern(/^\d{6}$/u)),
  sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  size: Schema.String,
});

const LsTreeTypeSchema = Schema.Literals(["blob", "tree", "commit"]);

const LsTreeSizeSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
).check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER));

const answerError = (message: string): GitPlumbingError =>
  gitPlumbingError("answer", message);

/**
 * Parses `git ls-tree -r --long -z` output. A symlink or submodule entry is
 * not a readable blob and is dropped rather than reported at a size git did
 * not give it.
 */
export const parseLsTreeOutput = (
  output: string
): Effect.Effect<readonly GitTreeEntry[], GitPlumbingError> =>
  Effect.gen(function* parse() {
    const entries: GitTreeEntry[] = [];
    for (const record of output.split("\0")) {
      if (record.length === 0) {
        continue;
      }
      const tab = record.indexOf("\t");
      if (tab === -1) {
        return yield* Effect.fail(answerError("a tree entry had no path"));
      }
      const meta = record.slice(0, tab);
      const filePath = record.slice(tab + 1);
      if (filePath.length === 0) {
        return yield* Effect.fail(
          answerError("a tree entry had an empty path")
        );
      }
      const match = LS_TREE_RECORD.exec(meta);
      if (match === null) {
        return yield* Effect.fail(answerError("a tree entry was malformed"));
      }
      const { mode, sha, size: sizeText, type: typeText } = match.groups ?? {};
      if (
        mode === undefined ||
        sha === undefined ||
        sizeText === undefined ||
        typeText === undefined
      ) {
        return yield* Effect.fail(answerError("a tree entry was malformed"));
      }
      const type = yield* Schema.decodeUnknownEffect(LsTreeTypeSchema)(
        typeText
      ).pipe(Effect.mapError(() => answerError("a tree entry was malformed")));
      const decoded = yield* Schema.decodeEffect(LsTreeMetaSchema)({
        mode,
        sha,
        size: sizeText,
      }).pipe(Effect.mapError(() => answerError("a tree entry was malformed")));
      if (type !== "blob") {
        continue;
      }
      if (decoded.mode === "120000" || decoded.mode === "160000") {
        continue;
      }
      const size =
        decoded.size === "-"
          ? null
          : yield* Schema.decodeEffect(LsTreeSizeSchema)(
              Number(decoded.size)
            ).pipe(
              Effect.mapError(() =>
                answerError("a tree entry had a malformed size")
              )
            );
      entries.push({ blobHash: decoded.sha, path: filePath, size });
    }
    return entries;
  });

const ShaSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));

interface ResolvedContext {
  readonly directory: string;
  readonly env: Record<string, string> | undefined;
  readonly maxOutputBytes: number | undefined;
  readonly repositoryUrl: string;
  readonly sshCommand: string | undefined;
  readonly timeoutMs: number | undefined;
  readonly token: string | undefined;
  readonly transport: GitTransport;
}

const resolveContext = (
  options: CommonOptions
): Effect.Effect<ResolvedContext, GitPlumbingError> =>
  Effect.gen(function* resolve() {
    const repositoryUrl = yield* normalizeRepositoryUrl(options.repositoryUrl);
    const transport = yield* transportOf(repositoryUrl);
    return {
      directory: options.directory,
      env: options.env,
      maxOutputBytes: options.maxOutputBytes,
      repositoryUrl,
      sshCommand: options.sshCommand,
      timeoutMs: options.timeoutMs,
      token: options.token,
      transport,
    };
  });

const runGit = (
  process: Process["Service"],
  context: ResolvedContext,
  args: readonly string[],
  acceptNonZero: boolean,
  cwd?: string,
  preserveStdoutBytes = false
): Effect.Effect<CommandResult, GitPlumbingError> =>
  Effect.gen(function* run() {
    const auth = gitEnvironment(
      context.transport,
      context.token,
      context.sshCommand,
      context.env
    );
    const spec: CommandSpec = {
      args: [...args],
      command: "git",
      env: auth.env,
      ...(preserveStdoutBytes ? { preserveStdoutBytes: true } : {}),
      ...(cwd === undefined ? {} : { cwd }),
      ...(Object.keys(auth.secrets).length === 0
        ? {}
        : { secrets: auth.secrets }),
      ...(context.timeoutMs === undefined
        ? {}
        : { timeoutMs: context.timeoutMs }),
      ...(context.maxOutputBytes === undefined
        ? {}
        : { maxOutputBytes: context.maxOutputBytes }),
    };
    const result = yield* process.run(spec).pipe(Effect.mapError(fromProcess));
    if (acceptNonZero) {
      return result;
    }
    return yield* expectSuccess(result).pipe(Effect.mapError(fromProcess));
  });

const succeedRemote = (
  result: CommandResult,
  token: string | undefined
): Effect.Effect<CommandResult, GitPlumbingError> =>
  result.exitCode === 0
    ? Effect.succeed(result)
    : Effect.fail(
        gitPlumbingError(
          "process",
          classifyGitRemoteFailure(result.stderr, token),
          "exit"
        )
      );

/**
 * The git plumbing service. Each method validates its input, derives the
 * repository's transport and credentials, and hands argv to the process
 * service; no method opens a child of its own.
 */
export class GitPlumbing extends Context.Service<
  GitPlumbing,
  {
    readonly catFile: (
      options: CatFileOptions
    ) => Effect.Effect<CommandResult, GitPlumbingError>;
    readonly clone: (
      options: CloneOptions
    ) => Effect.Effect<CommandResult, GitPlumbingError>;
    readonly diff: (
      options: DiffOptions
    ) => Effect.Effect<CommandResult, GitPlumbingError>;
    readonly fetch: (
      options: FetchOptions
    ) => Effect.Effect<CommandResult, GitPlumbingError>;
    readonly lsTree: (
      options: LsTreeOptions
    ) => Effect.Effect<readonly GitTreeEntry[], GitPlumbingError>;
    readonly revParse: (
      options: RevParseOptions
    ) => Effect.Effect<CommandResult, GitPlumbingError>;
    readonly revParseCommit: (
      options: RevParseOptions
    ) => Effect.Effect<string | null, GitPlumbingError>;
  }
>()("knowledge/git/GitPlumbing") {
  static readonly layer: Layer.Layer<GitPlumbing, never, Process> =
    Layer.effect(
      GitPlumbing,
      Effect.gen(function* make() {
        const process = yield* Process;

        const clone = Effect.fnUntraced(function* cloneOne(
          options: CloneOptions
        ) {
          const decoded = yield* Schema.decodeEffect(CloneOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the clone options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          // A partial clone trims blob transfer, but a local transport has no
          // remote object store to filter against, so it is left whole.
          const filterBlobs =
            decoded.filterBlobs ?? context.transport !== "file";
          const args = [
            "clone",
            ...((decoded.bare ?? true) ? ["--bare"] : []),
            ...(filterBlobs ? ["--filter=blob:none"] : []),
            "--",
            context.repositoryUrl,
            decoded.directory,
          ];
          // The clone target need not exist yet, so git runs from the inherited
          // working directory rather than a directory it is about to create.
          const result = yield* runGit(process, context, args, true);
          return yield* succeedRemote(result, context.token);
        });

        const fetch = Effect.fnUntraced(function* fetchOne(
          options: FetchOptions
        ) {
          const decoded = yield* Schema.decodeEffect(FetchOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the fetch options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          const remote = decoded.remote ?? "origin";
          const refspecs = decoded.refspecs ?? [
            `+refs/heads/*:refs/remotes/${remote}/*`,
            "+refs/tags/*:refs/tags/*",
          ];
          const args = [
            "fetch",
            ...((decoded.prune ?? true) ? ["--prune"] : []),
            "--",
            remote,
            ...refspecs,
          ];
          const result = yield* runGit(
            process,
            context,
            args,
            true,
            context.directory
          );
          return yield* succeedRemote(result, context.token);
        });

        const diff = Effect.fnUntraced(function* diffOne(options: DiffOptions) {
          const decoded = yield* Schema.decodeEffect(DiffOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the diff options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          const paths = decoded.paths ?? [];
          const args = [
            "diff",
            ...((decoded.exitCode ?? true) ? ["--exit-code"] : []),
            ...(decoded.nameOnly ? ["--name-only"] : []),
            ...(decoded.binary ? ["--binary"] : []),
            ...(decoded.from === undefined ? [] : [decoded.from]),
            ...(decoded.to === undefined ? [] : [decoded.to]),
            "--",
            ...paths,
          ];
          // Exit 1 means "the diff is not empty", a reading the caller wants.
          return yield* runGit(process, context, args, true, context.directory);
        });

        const catFile = Effect.fnUntraced(function* catFileOne(
          options: CatFileOptions
        ) {
          const decoded = yield* Schema.decodeEffect(CatFileOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the cat-file options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          const args = [
            "cat-file",
            ...(decoded.pretty ? ["-p"] : []),
            decoded.type ?? "blob",
            decoded.object,
          ];
          return yield* runGit(
            process,
            context,
            args,
            false,
            context.directory,
            decoded.type === "blob" || decoded.type === undefined
          );
        });

        const lsTree = Effect.fnUntraced(function* lsTreeOne(
          options: LsTreeOptions
        ) {
          const decoded = yield* Schema.decodeEffect(LsTreeOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the ls-tree options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          const paths = decoded.paths ?? [];
          const args = [
            "ls-tree",
            ...((decoded.recursive ?? true) ? ["-r"] : []),
            "--long",
            "-z",
            decoded.treeish,
            "--",
            ...paths,
          ];
          const result = yield* runGit(
            process,
            context,
            args,
            false,
            context.directory
          );
          return yield* parseLsTreeOutput(result.stdout);
        });

        const revParse = Effect.fnUntraced(function* revParseOne(
          options: RevParseOptions
        ) {
          const decoded = yield* Schema.decodeEffect(RevParseOptionsSchema)(
            options
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("decode", "the rev-parse options did not decode")
            )
          );
          const context = yield* resolveContext(decoded);
          const args = [
            "rev-parse",
            "--verify",
            "--end-of-options",
            decoded.candidate,
          ];
          return yield* runGit(process, context, args, true, context.directory);
        });

        const revParseCommit = Effect.fnUntraced(function* revParseCommitOne(
          options: RevParseOptions
        ) {
          const result = yield* revParse(options);
          if (result.exitCode !== 0) {
            return null;
          }
          const commit = yield* Schema.decodeEffect(ShaSchema)(
            result.stdout.trim()
          ).pipe(
            Effect.mapError(() =>
              gitPlumbingError("answer", "rev-parse did not return a commit")
            )
          );
          return commit;
        });

        return GitPlumbing.of({
          catFile,
          clone,
          diff,
          fetch,
          lsTree,
          revParse,
          revParseCommit,
        });
      })
    );
}
