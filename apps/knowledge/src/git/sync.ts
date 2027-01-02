/**
 * Incremental git source: the pieces that decide what changed between a
 * stored manifest and a commit's tree, and the loop that applies those
 * changes to document versions.
 *
 * A path is tracked by its blob hash, so an unchanged blob is never read.
 * A modified path keeps its document identity and bumps the version, a
 * deleted path leaves a tombstone, and a deleted blob reappearing at a new
 * path is a rename with lineage on both sides.
 *
 * Every input crossing a boundary is decoded with `Schema`, every failure is
 * a typed `GitSourceError`, and nothing here opens a process: the repository
 * and store ports are supplied by the caller.
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Data, Effect, Schema } from "effect";

import { firstMarkdownHeading } from "../chunk/layout.ts";
import {
  GitTokenSchema,
  GitTreeEntrySchema,
  normalizeRepositoryUrl,
} from "./plumbing.ts";
import type { GitTreeEntry } from "./plumbing.ts";

export type { GitTreeEntry } from "./plumbing.ts";

/** Documents produced by this source carry `source = "git"` (ADR-002 D3). */
export const GIT_SOURCE_KIND = "git";

/**
 * Default cap on blob size; anything bigger is skipped as too-large
 * (knowledge ingestion, not bulk load). Configurable per source.
 */
export const DEFAULT_MAX_BLOB_BYTES = 1_048_576;

/** Blobs read ahead of the write loop; caps how much blob text a sync holds. */
export const SYNC_READ_CONCURRENCY = 4;

// The ways a sync can fail to produce a report. `config` and `pattern` name
// a caller mistake, `decode` an answer that does not match the contract,
// `plan` an inconsistency between the manifest and the tree, and
// `repository`/`store` a failure of the port the caller supplied.
export const GitSourceErrorKindSchema = Schema.Literals([
  "config",
  "pattern",
  "decode",
  "plan",
  "repository",
  "store",
]);
export type GitSourceErrorKind = typeof GitSourceErrorKindSchema.Type;

export class GitSourceError extends Data.TaggedError("GitSourceError")<{
  readonly kind: GitSourceErrorKind;
  readonly message: string;
}> {}

export const gitSourceError = (
  kind: GitSourceErrorKind,
  message: string
): GitSourceError => new GitSourceError({ kind, message });

const decodeOr = <A>(
  schema: Schema.Decoder<A, never>,
  value: unknown,
  kind: GitSourceErrorKind,
  message: string
): Effect.Effect<A, GitSourceError> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => gitSourceError(kind, message))
  );

const decodeConfig = <A>(
  schema: Schema.Decoder<A, never>,
  value: unknown,
  message: string
): Effect.Effect<A, GitSourceError> =>
  decodeOr(schema, value, "config", message);

const NamespaceSchema = Schema.String.check(
  Schema.isPattern(/^[\w.-]{1,128}$/u)
);

export const GitObjectShaSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}$/u)
);
const ShaSchema = GitObjectShaSchema;

const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0));

// Refs are the only caller-controlled git argument; reject option smuggling
// and revision syntax that would make one ref mean more than one revision.
export const GitRefSchema = Schema.String.check(
  Schema.isPattern(
    /^(?!-)(?!\/)(?!.*\.\.)(?!.*@\{)(?!.*[~^:?*[\]\\])(?!.*\/$)(?!.*\.$)(?!.*\.lock$)[^\s\0]{1,256}$/u
  )
);

// A pattern must name something, sit on one line, and stay path-sized.
const PathPatternSchema = Schema.String.check(
  Schema.isPattern(/^(?=.*\S)[^\0\r\n]{1,4096}$/u)
);

const IncludePatternsSchema = Schema.Array(PathPatternSchema).check(
  Schema.isMinLength(1)
);

const ExcludePatternsSchema = Schema.Array(PathPatternSchema);

const GitSourceConfigShape = Schema.Struct({
  applyDefaultExcludes: Schema.optionalKey(Schema.Boolean),
  cacheDir: Schema.optionalKey(Schema.NullOr(Schema.String)),
  exclude: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  include: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  maxBlobBytes: Schema.optionalKey(Schema.Unknown),
  namespace: Schema.Unknown,
  ref: Schema.Unknown,
  refresh: Schema.optionalKey(Schema.Boolean),
  repositoryUrl: Schema.Unknown,
  token: Schema.optionalKey(Schema.Unknown),
});

export interface GitSourceConfig {
  readonly cacheDir?: string | null;
  /** Drop the default dir/lockfile/generated excludes. Default `false`. */
  readonly applyDefaultExcludes?: boolean;
  /** Exclude globs (gitignore-lite), unioned with the defaults. */
  readonly exclude?: readonly string[];
  /** Include globs (gitignore-lite). Defaults to `["**"]`. */
  readonly include?: readonly string[];
  /** Defaults to `DEFAULT_MAX_BLOB_BYTES`. */
  readonly maxBlobBytes?: number;
  readonly namespace: string;
  /** Branch, tag, or commit-ish. */
  readonly ref: string;
  /** Fetch new commits on open. Default `true`. */
  readonly refresh?: boolean;
  /** https, ssh/scp, or absolute local path. */
  readonly repositoryUrl: string;
  /** In-memory only; transport configuration supplies the value. */
  readonly token?: string | null;
}

export interface ResolvedGitSourceConfig {
  readonly applyDefaultExcludes: boolean;
  readonly cacheDir: string | null;
  readonly exclude: readonly string[];
  readonly include: readonly string[];
  readonly maxBlobBytes: number;
  readonly namespace: string;
  readonly ref: string;
  readonly refresh: boolean;
  readonly repositoryUrl: string;
  readonly token: string | null;
}

/**
 * Applies the published defaults and validates every field before a sync
 * uses it: a bad pattern or ref would otherwise become a runtime surprise
 * partway through the tree.
 */
export const resolveGitSourceConfig = (
  config: GitSourceConfig
): Effect.Effect<ResolvedGitSourceConfig, GitSourceError> =>
  Effect.gen(function* resolve() {
    const input = yield* Schema.decodeUnknownEffect(GitSourceConfigShape)(
      config
    ).pipe(
      Effect.mapError(() =>
        gitSourceError("config", "the git source configuration did not decode")
      )
    );
    const namespace = yield* decodeConfig(
      NamespaceSchema,
      input.namespace,
      "invalid namespace; expected 1-128 word characters, dots or dashes"
    );
    const ref = yield* decodeConfig(
      GitRefSchema,
      input.ref,
      "invalid git ref; it must be a single branch, tag or commit"
    );
    const rawRepositoryUrl = yield* decodeConfig(
      Schema.String,
      input.repositoryUrl,
      "repositoryUrl must be a string"
    );
    const repositoryUrl = yield* normalizeRepositoryUrl(rawRepositoryUrl).pipe(
      Effect.mapError((error) =>
        gitSourceError("config", `repositoryUrl: ${error.message}`)
      )
    );
    const include =
      input.include === undefined
        ? ["**"]
        : yield* decodeConfig(
            IncludePatternsSchema,
            input.include,
            "include must be a non-empty array of glob strings"
          );
    const exclude =
      input.exclude === undefined
        ? []
        : yield* decodeConfig(
            ExcludePatternsSchema,
            input.exclude,
            "exclude contains an invalid glob pattern"
          );
    const maxBlobBytes =
      input.maxBlobBytes === undefined
        ? DEFAULT_MAX_BLOB_BYTES
        : yield* decodeConfig(
            PositiveInteger,
            input.maxBlobBytes,
            "maxBlobBytes must be an integer >= 1"
          );
    const token =
      input.token === undefined || input.token === null
        ? null
        : yield* decodeConfig(
            GitTokenSchema,
            input.token,
            "token must be a whitespace-free string (8-512 chars)"
          );
    return {
      applyDefaultExcludes: input.applyDefaultExcludes ?? true,
      cacheDir: input.cacheDir ?? null,
      exclude,
      include,
      maxBlobBytes,
      namespace,
      ref,
      refresh: input.refresh ?? true,
      repositoryUrl,
      token,
    };
  });

const globSegmentSource = (segment: string): string =>
  segment
    .replaceAll(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replaceAll("*", "[^/]*")
    .replaceAll("?", "[^/]");

const globRegexCache = new Map<string, RegExp>();

/**
 * gitignore-lite: `*`/`?` within a segment, `**` across segments, a leading
 * `/` anchors at the root, and a pattern without `/` matches at any depth.
 * A pattern that cannot name a path returns null instead of a regex that
 * silently matches the wrong thing.
 */
const compileGlob = (pattern: string): RegExp | null => {
  const cached = globRegexCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  if (pattern.length === 0 || /[\0\r\n]/u.test(pattern)) {
    return null;
  }
  let body = pattern.replace(/\/+$/u, "");
  if (body.length === 0) {
    return null;
  }
  const anchored = body.startsWith("/");
  if (anchored) {
    body = body.slice(1);
  }
  const segments = body.split("/");
  let source = "";
  for (const [index, segment] of segments.entries()) {
    const isLast = index === segments.length - 1;
    if (segment === "**") {
      source += isLast ? "(?:[^/]+/)*[^/]*" : "(?:[^/]+/)*";
      continue;
    }
    source += globSegmentSource(segment);
    if (!isLast) {
      source += "/";
    }
  }
  if (!anchored && segments.length === 1) {
    // A bare name matches any segment, and a directory hit takes its subtree.
    source = `(?:.*/)?${source}(?:/.*)?`;
  } else if (!anchored) {
    source = `(?:.*/)?${source}`;
  }
  const regex = new RegExp(`^${source}$`, "u");
  globRegexCache.set(pattern, regex);
  return regex;
};

export const matchGitPath = (
  pattern: string,
  filePath: string
): Effect.Effect<boolean, GitSourceError> => {
  const regex = compileGlob(pattern);
  return regex === null
    ? Effect.fail(
        gitSourceError(
          "pattern",
          `invalid path pattern ${JSON.stringify(pattern)}`
        )
      )
    : Effect.succeed(regex.test(filePath));
};

const testPattern = (pattern: string, filePath: string): boolean => {
  const regex = compileGlob(pattern);
  return regex !== null && regex.test(filePath);
};

const testAnyPattern = (
  patterns: readonly string[],
  filePath: string
): boolean => patterns.some((pattern) => testPattern(pattern, filePath));

const EXCLUDED_DIRECTORIES = [
  ".cache",
  ".git",
  ".gradle",
  ".hg",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".parcel-cache",
  ".pytest_cache",
  ".ruff_cache",
  ".svn",
  ".terraform",
  ".tox",
  ".turbo",
  ".venv",
  "__pycache__",
  "bower_components",
  "build",
  "codegen",
  "coverage",
  "dist",
  "gen",
  "generated",
  "node_modules",
  "out",
  "target",
  "third-party",
  "third_party",
  "venv",
  "vendor",
];

const EXCLUDED_LOCKFILES = [
  "*.lock",
  "bun.lockb",
  "Cargo.lock",
  "Cartfile.resolved",
  "composer.lock",
  "flake.lock",
  "Gemfile.lock",
  "go.sum",
  "go.work.sum",
  "mix.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "bun.lock",
  "Package.resolved",
  "packages.lock.json",
  "Paket.lock",
  "Pipfile.lock",
  "pdm.lock",
  "pnpm-lock.yaml",
  "Podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
];

const EXCLUDED_GENERATED_FILES = [
  "*.d.ts",
  "*.freezed.dart",
  "*.g.dart",
  "*.generated.*",
  "*.map",
  "*.min.css",
  "*.min.js",
  "*.min.mjs",
  "*.pb.cc",
  "*.pb.go",
  "*.pb.h",
  "*_pb2.py",
  "*_pb2_grpc.py",
];

/** Applied even with `applyDefaultExcludes: false`. */
const SECRET_NAME_PATTERNS = [
  ".env",
  ".env.*",
  ".htpasswd",
  ".netrc",
  "credentials",
  "credentials.*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  "id_rsa*",
  "*.gpg",
  "*.jks",
  "*.keystore",
  "*.key",
  "*.ovpn",
  "*.p12",
  "*.pem",
  "*.pfx",
  "*.ppk",
  "secrets",
  "secrets.*",
];

export const DEFAULT_EXCLUDE_PATTERNS = [
  ...EXCLUDED_DIRECTORIES,
  ...EXCLUDED_LOCKFILES,
  ...EXCLUDED_GENERATED_FILES,
  ...SECRET_NAME_PATTERNS,
];

export const isDefaultExcluded = (filePath: string): boolean =>
  testAnyPattern(DEFAULT_EXCLUDE_PATTERNS, filePath);

export const looksSecretNamed = (filePath: string): boolean =>
  testAnyPattern(SECRET_NAME_PATTERNS, filePath);

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mdx", "mkd"]);

const CODE_EXTENSIONS = new Set([
  "astro",
  "bash",
  "bazel",
  "bzl",
  "c",
  "cc",
  "cfg",
  "clj",
  "cljs",
  "conf",
  "cpp",
  "cs",
  "css",
  "cxx",
  "dart",
  "el",
  "erl",
  "ex",
  "exs",
  "fish",
  "gql",
  "go",
  "gradle",
  "graphql",
  "groovy",
  "h",
  "haml",
  "hcl",
  "hpp",
  "hs",
  "htm",
  "html",
  "hxx",
  "ini",
  "ipynb",
  "java",
  "jl",
  "js",
  "json",
  "json5",
  "jsonc",
  "jsonnet",
  "jsx",
  "kt",
  "kts",
  "less",
  "lua",
  "m",
  "mm",
  "nix",
  "php",
  "pl",
  "pm",
  "proto",
  "ps1",
  "py",
  "pyi",
  "r",
  "rb",
  "rs",
  "sass",
  "scala",
  "scss",
  "sh",
  "svelte",
  "sql",
  "swift",
  "tf",
  "toml",
  "ts",
  "tsx",
  "vim",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zig",
  "zsh",
]);

const CODE_FILENAMES = new Set([
  "cmakelists.txt",
  "dockerfile",
  "gemfile",
  "justfile",
  "makefile",
  "makefile.am",
  "makefile.in",
  "rakefile",
  "vagrantfile",
]);

const BINARY_EXTENSIONS = new Set([
  "7z",
  "a",
  "avif",
  "bin",
  "bmp",
  "bz2",
  "class",
  "db",
  "deb",
  "dll",
  "doc",
  "docx",
  "dylib",
  "eot",
  "exe",
  "flac",
  "gif",
  "gz",
  "h5",
  "heic",
  "ico",
  "img",
  "iso",
  "jar",
  "jpeg",
  "jpg",
  "mkv",
  "mov",
  "mp3",
  "mp4",
  "o",
  "ogg",
  "onnx",
  "otf",
  "parquet",
  "pdf",
  "pickle",
  "pkl",
  "png",
  "ppt",
  "pptx",
  "pt",
  "pyd",
  "rar",
  "rpm",
  "so",
  "sqlite",
  "sqlite3",
  "tar",
  "tgz",
  "tif",
  "tiff",
  "ttf",
  "wav",
  "wasm",
  "webp",
  "woff",
  "woff2",
  "xls",
  "xlsx",
  "xz",
  "zip",
  "zst",
]);

const PRIVATE_KEY_PATTERN =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/u;
const UTF8_REPLACEMENT_RATIO = 0.01;

export const ContentKindSchema = Schema.Literals(["code", "markdown", "text"]);
export type ContentKind = typeof ContentKindSchema.Type;

export interface ContentClassification {
  readonly contentKind: ContentKind;
  readonly language: string | null;
}

const fileExtension = (filePath: string): string | null => {
  const fileName = path.basename(filePath);
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) {
    return null;
  }
  return fileName.slice(dot + 1).toLowerCase();
};

export const classifyContent = (filePath: string): ContentClassification => {
  const extension = fileExtension(filePath);
  if (extension !== null && MARKDOWN_EXTENSIONS.has(extension)) {
    return { contentKind: "markdown", language: "markdown" };
  }
  if (extension !== null && CODE_EXTENSIONS.has(extension)) {
    return { contentKind: "code", language: extension };
  }
  const fileName = path.basename(filePath).toLowerCase();
  if (CODE_FILENAMES.has(fileName)) {
    return {
      contentKind: "code",
      language: fileName.replace(/\..*$/u, ""),
    };
  }
  return { contentKind: "text", language: null };
};

export const isBinaryExtension = (filePath: string): boolean => {
  const extension = fileExtension(filePath);
  return extension !== null && BINARY_EXTENSIONS.has(extension);
};

/**
 * A NUL byte, or more than 1% U+FFFD after UTF-8 decode, marks a blob
 * binary; real UTF-8 never trips this, latin-1/UTF-16 payloads do.
 */
export const sniffBinary = (bytes: Uint8Array): boolean => {
  if (bytes.includes(0)) {
    return true;
  }
  const decoded = new TextDecoder("utf-8").decode(bytes);
  if (decoded.length === 0) {
    return false;
  }
  const replacements = decoded.split("\uFFFD").length - 1;
  return replacements / decoded.length > UTF8_REPLACEMENT_RATIO;
};

export const contentLooksSecret = (text: string): boolean =>
  PRIVATE_KEY_PATTERN.test(text);

export type BlobAssessment =
  | {
      readonly contentHash: string;
      readonly kind: "text";
      readonly text: string;
    }
  | { readonly kind: "binary" | "empty" | "secret" | "too-large" };

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf-8").digest("hex");

/**
 * Ingest gate, in order: empty, too-large, secret-named, binary, secret
 * content, text. `contentHash` covers the exact stored text.
 */
export const assessBlob = (
  filePath: string,
  blob: Uint8Array,
  maxBlobBytes: number
): BlobAssessment => {
  if (blob.byteLength === 0) {
    return { kind: "empty" };
  }
  if (blob.byteLength > maxBlobBytes) {
    return { kind: "too-large" };
  }
  if (looksSecretNamed(filePath)) {
    return { kind: "secret" };
  }
  if (isBinaryExtension(filePath) || sniffBinary(blob)) {
    return { kind: "binary" };
  }
  const text = new TextDecoder("utf-8").decode(blob);
  if (contentLooksSecret(text)) {
    return { kind: "secret" };
  }
  return { contentHash: sha256Hex(text), kind: "text", text };
};

/** Commit-pinned web URL for one file: exact for GitHub, GitLab, and
 * Bitbucket, best-effort elsewhere, `file://` for local checkouts. */
export const canonicalSourceUrl = (
  repositoryUrl: string,
  commitSha: string,
  filePath: string
): Effect.Effect<string, GitSourceError> =>
  Effect.gen(function* canonical() {
    const normalized = yield* normalizeRepositoryUrl(repositoryUrl).pipe(
      Effect.mapError((error) =>
        gitSourceError("config", `repositoryUrl: ${error.message}`)
      )
    );
    if (normalized.startsWith("file://")) {
      return pathToFileURL(path.join(fileURLToPath(normalized), filePath)).href;
    }
    if (path.isAbsolute(normalized)) {
      return pathToFileURL(path.join(normalized, filePath)).href;
    }
    const url = yield* Effect.try({
      catch: () =>
        gitSourceError("config", "repositoryUrl: the URL cannot be parsed"),
      try: () => new URL(normalized),
    });
    // `url.origin` is "null" for non-special schemes (ssh:, git:); build the
    // base explicitly and map clone transports to their web scheme.
    const scheme =
      url.protocol === "ssh:" || url.protocol === "git:"
        ? "https:"
        : url.protocol;
    const host = `${url.hostname.toLowerCase()}${
      url.port.length > 0 ? `:${url.port}` : ""
    }`;
    const base = `${scheme}//${host}${url.pathname
      .replace(/\.git$/u, "")
      .replace(/\/+$/u, "")}`;
    if (host === "gitlab.com" || host.endsWith(".gitlab.com")) {
      return `${base}/-/blob/${commitSha}/${filePath}`;
    }
    if (host === "bitbucket.org") {
      return `${base}/src/${commitSha}/${filePath}`;
    }
    const webPath =
      host === "github.com"
        ? filePath.split("/").map(encodeURIComponent).join("/")
        : filePath;
    return `${base}/blob/${commitSha}/${webPath}`;
  });

/** Deterministic RFC-4122-v5-shaped document id: sha1(ns, "git", path). */
export const documentIdFor = (
  namespace: string,
  externalId: string
): string => {
  const digest = createHash("sha1")
    .update(`${namespace}\u0000${GIT_SOURCE_KIND}\u0000${externalId}`, "utf-8")
    .digest("hex");
  const variantNibble = Number.parseInt(digest[16] ?? "8", 16);
  const variant = ((variantNibble % 4) + 8).toString(16);
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `${variant}${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join("-");
};

/** Keyed on (namespace, repositoryUrl, ref): a new ref starts a fresh manifest. */
export const deriveSourceKey = (resolved: {
  readonly namespace: string;
  readonly ref: string;
  readonly repositoryUrl: string;
}): string =>
  `git-${createHash("sha256")
    .update(
      `${resolved.namespace}\u0000${resolved.repositoryUrl}\u0000${resolved.ref}`,
      "utf-8"
    )
    .digest("hex")
    .slice(0, 24)}`;

export const GitManifestEntrySchema = Schema.Struct({
  blobHash: ShaSchema,
  contentHash: Schema.NonEmptyString,
  documentId: Schema.NonEmptyString,
  firstCommitSha: ShaSchema,
  path: Schema.NonEmptyString,
  version: PositiveInteger,
});
export type GitManifestEntry = typeof GitManifestEntrySchema.Type;

export const GitSourceManifestSchema = Schema.Struct({
  /** `null` before the first successful sync. */
  commitSha: Schema.NullOr(ShaSchema),
  entries: Schema.Record(Schema.String, GitManifestEntrySchema),
  sourceKey: Schema.NonEmptyString,
});
export type GitSourceManifest = typeof GitSourceManifestSchema.Type;

export const GitSyncOpKindSchema = Schema.Literals([
  "added",
  "deleted",
  "modified",
  "renamed",
  "unchanged",
]);
export type GitSyncOpKind = typeof GitSyncOpKindSchema.Type;

const SizeSchema = Schema.NullOr(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).check(
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
  )
);

export const GitSyncOpSchema = Schema.Union([
  Schema.Struct({
    blobHash: ShaSchema,
    documentId: Schema.NonEmptyString,
    kind: Schema.Literal("added"),
    path: Schema.NonEmptyString,
    size: SizeSchema,
  }),
  Schema.Struct({
    blobHash: Schema.NullOr(ShaSchema),
    documentId: Schema.NonEmptyString,
    kind: Schema.Literal("deleted"),
    path: Schema.NonEmptyString,
    previous: Schema.NullOr(GitManifestEntrySchema),
  }),
  Schema.Struct({
    blobHash: ShaSchema,
    documentId: Schema.NonEmptyString,
    kind: Schema.Literal("modified"),
    path: Schema.NonEmptyString,
    previous: GitManifestEntrySchema,
    size: SizeSchema,
  }),
  Schema.Struct({
    blobHash: ShaSchema,
    documentId: Schema.NonEmptyString,
    fromPath: Schema.NonEmptyString,
    kind: Schema.Literal("renamed"),
    previous: GitManifestEntrySchema,
    size: SizeSchema,
    toPath: Schema.NonEmptyString,
  }),
  Schema.Struct({
    blobHash: ShaSchema,
    documentId: Schema.NonEmptyString,
    kind: Schema.Literal("unchanged"),
    path: Schema.NonEmptyString,
  }),
]);
export type GitSyncOp = typeof GitSyncOpSchema.Type;

const primaryPath = (op: GitSyncOp): string =>
  op.kind === "renamed" ? op.toPath : op.path;

const compareTreeEntries = (
  left: GitTreeEntry,
  right: GitTreeEntry
): number => {
  if (left.path < right.path) {
    return -1;
  }
  if (left.path > right.path) {
    return 1;
  }
  return 0;
};

export const GitLiveDocumentSchema = Schema.Struct({
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
});
export type GitLiveDocument = typeof GitLiveDocumentSchema.Type;

const compareLiveDocuments = (
  left: GitLiveDocument,
  right: GitLiveDocument
): number => {
  if (left.externalId < right.externalId) {
    return -1;
  }
  if (left.externalId > right.externalId) {
    return 1;
  }
  if (left.documentId < right.documentId) {
    return -1;
  }
  if (left.documentId > right.documentId) {
    return 1;
  }
  return 0;
};

/**
 * Diff the manifest against the current tree, deterministically. A deletion
 * paired with an add of the same blob is a rename; the same blob at two live
 * paths is a copy and both stay adds. Known-live documents absent from both
 * the manifest and the current tree emit orphan deletions that never pair as
 * renames, carrying their stored document id when provided.
 */
export const planGitSource = (
  manifest: GitSourceManifest,
  tree: readonly GitTreeEntry[],
  namespace: string,
  knownLiveDocuments: readonly (string | GitLiveDocument)[] = []
): Effect.Effect<readonly GitSyncOp[], GitSourceError> =>
  Effect.gen(function* plan() {
    const decodedManifest = yield* decodeOr(
      GitSourceManifestSchema,
      manifest,
      "decode",
      "the stored manifest did not decode"
    );
    const decodedTree = yield* decodeOr(
      Schema.Array(GitTreeEntrySchema),
      tree,
      "decode",
      "the repository tree did not decode"
    );
    const decodedNamespace = yield* decodeOr(
      NamespaceSchema,
      namespace,
      "config",
      "invalid namespace"
    );
    const decodedLiveDocs = yield* decodeOr(
      Schema.Array(
        Schema.Union([Schema.NonEmptyString, GitLiveDocumentSchema])
      ),
      knownLiveDocuments,
      "decode",
      "the known-live documents did not decode"
    );
    const current = decodedTree.toSorted(compareTreeEntries);
    const currentPaths = new Set(current.map((entry) => entry.path));
    const currentDocumentIds = new Set(
      current.map((entry) => documentIdFor(decodedNamespace, entry.path))
    );
    const previousPaths = Object.keys(decodedManifest.entries).toSorted();
    const unchanged: Extract<GitSyncOp, { kind: "unchanged" }>[] = [];
    const added: Extract<GitSyncOp, { kind: "added" }>[] = [];
    const modified: Extract<GitSyncOp, { kind: "modified" }>[] = [];
    const deleted: Extract<GitSyncOp, { kind: "deleted" }>[] = [];
    for (const entry of current) {
      const previous = decodedManifest.entries[entry.path];
      if (previous === undefined) {
        added.push({
          blobHash: entry.blobHash,
          documentId: documentIdFor(decodedNamespace, entry.path),
          kind: "added",
          path: entry.path,
          size: entry.size,
        });
      } else if (previous.blobHash === entry.blobHash) {
        unchanged.push({
          blobHash: entry.blobHash,
          documentId: previous.documentId,
          kind: "unchanged",
          path: entry.path,
        });
      } else {
        modified.push({
          blobHash: entry.blobHash,
          documentId: previous.documentId,
          kind: "modified",
          path: entry.path,
          previous,
          size: entry.size,
        });
      }
    }
    for (const stalePath of previousPaths) {
      if (currentPaths.has(stalePath)) {
        continue;
      }
      const previous = decodedManifest.entries[stalePath];
      if (previous === undefined) {
        return yield* Effect.fail(
          gitSourceError("plan", `manifest lost entry ${stalePath}`)
        );
      }
      deleted.push({
        blobHash: previous.blobHash,
        documentId: previous.documentId,
        kind: "deleted",
        path: stalePath,
        previous,
      });
    }
    const manifestPaths = new Set(previousPaths);
    const seenOrphanIds = new Set<string>();
    const orphans: GitLiveDocument[] = [];
    for (const entry of decodedLiveDocs) {
      const live: GitLiveDocument =
        typeof entry === "string"
          ? {
              documentId: documentIdFor(decodedNamespace, entry),
              externalId: entry,
            }
          : entry;
      if (
        currentPaths.has(live.externalId) ||
        manifestPaths.has(live.externalId) ||
        currentDocumentIds.has(live.documentId) ||
        seenOrphanIds.has(live.documentId)
      ) {
        continue;
      }
      seenOrphanIds.add(live.documentId);
      orphans.push(live);
    }
    orphans.sort(compareLiveDocuments);
    for (const orphan of orphans) {
      deleted.push({
        blobHash: null,
        documentId: orphan.documentId,
        kind: "deleted",
        path: orphan.externalId,
        previous: null,
      });
    }
    // Same blob hash on a delete and an add is a rename (git mv without edits).
    // Orphan deletes carry no blob hash and never pair into renames.
    const consumedDeletes = new Set<string>();
    const renamed: Extract<GitSyncOp, { kind: "renamed" }>[] = [];
    for (const add of added) {
      const source = deleted.find(
        (candidate) =>
          !consumedDeletes.has(candidate.path) &&
          candidate.blobHash !== null &&
          candidate.previous !== null &&
          candidate.blobHash === add.blobHash
      );
      if (source === undefined || source.previous === null) {
        continue;
      }
      consumedDeletes.add(source.path);
      renamed.push({
        blobHash: add.blobHash,
        documentId: documentIdFor(decodedNamespace, add.path),
        fromPath: source.path,
        kind: "renamed",
        previous: source.previous,
        size: add.size,
        toPath: add.path,
      });
    }
    const renamedPaths = new Set(renamed.map((rename) => rename.toPath));
    const keptAdds = added.filter((add) => !renamedPaths.has(add.path));
    const remainingDeletes = deleted.filter(
      (candidate) => !consumedDeletes.has(candidate.path)
    );
    return [
      ...unchanged,
      ...keptAdds,
      ...modified,
      ...renamed,
      ...remainingDeletes,
    ];
  });

export const GitSourceDocumentSchema = Schema.Struct({
  blobHash: ShaSchema,
  commitSha: ShaSchema,
  contentHash: Schema.NonEmptyString,
  contentKind: ContentKindSchema,
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  firstCommitSha: ShaSchema,
  language: Schema.NullOr(Schema.String),
  lineRange: Schema.Struct({
    end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    start: PositiveInteger,
  }),
  namespace: NamespaceSchema,
  path: Schema.NonEmptyString,
  previousBlobHash: Schema.NullOr(ShaSchema),
  previousContentHash: Schema.NullOr(Schema.NonEmptyString),
  ref: GitRefSchema,
  renamedFrom: Schema.NullOr(Schema.NonEmptyString),
  repositoryUrl: Schema.String,
  source: Schema.Literal(GIT_SOURCE_KIND),
  text: Schema.String,
  title: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  version: PositiveInteger,
});
export type GitSourceDocument = typeof GitSourceDocumentSchema.Type;

export const GitTombstoneSchema = Schema.Struct({
  blobHash: Schema.NullOr(ShaSchema),
  contentHash: Schema.NullOr(Schema.NonEmptyString),
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  namespace: NamespaceSchema,
  renamedTo: Schema.NullOr(Schema.NonEmptyString),
  tombstoneCommitSha: ShaSchema,
  version: Schema.NullOr(PositiveInteger),
});
export type GitTombstone = typeof GitTombstoneSchema.Type;

/** The tree one commit exposes, as the repository port answers it. */
export interface GitRepository {
  /** One path's blob at a commit, or null when the path is absent. */
  readonly findBlob: (
    commitSha: string,
    filePath: string
  ) => Effect.Effect<GitTreeEntry | null, GitSourceError>;
  readonly listBlobs: (
    commitSha: string
  ) => Effect.Effect<readonly GitTreeEntry[], GitSourceError>;
  readonly readBlob: (
    blobHash: string
  ) => Effect.Effect<Uint8Array, GitSourceError>;
  readonly resolveCommit: (
    ref: string
  ) => Effect.Effect<string, GitSourceError>;
}

/** The durable side of a sync: the manifest and the document rows. */
export interface GitSourceStore {
  /** Live documents for this source's namespace, consulted on fresh-manifest replays. */
  readonly listLiveExternalIds?: (
    namespace: string
  ) => Effect.Effect<readonly (string | GitLiveDocument)[], GitSourceError>;
  readonly loadManifest: (
    sourceKey: string
  ) => Effect.Effect<GitSourceManifest, GitSourceError>;
  readonly saveManifest: (
    manifest: GitSourceManifest
  ) => Effect.Effect<void, GitSourceError>;
  readonly tombstoneDocument: (
    tombstone: GitTombstone
  ) => Effect.Effect<void, GitSourceError>;
  readonly upsertDocument: (
    document: GitSourceDocument
  ) => Effect.Effect<void, GitSourceError>;
}

export interface InMemoryGitSourceStore extends GitSourceStore {
  readonly documents: Map<string, GitSourceDocument>;
  readonly manifests: Map<string, GitSourceManifest>;
  readonly tombstones: GitTombstone[];
}

export const createInMemoryGitSourceStore = (): InMemoryGitSourceStore => {
  const documents = new Map<string, GitSourceDocument>();
  const manifests = new Map<string, GitSourceManifest>();
  const tombstones: GitTombstone[] = [];
  return {
    documents,
    listLiveExternalIds: (namespace) =>
      Effect.sync(() =>
        [...documents.values()]
          .filter((document) => document.namespace === namespace)
          .map((document) => ({
            documentId: document.documentId,
            externalId: document.externalId,
          }))
          .toSorted(compareLiveDocuments)
      ),
    loadManifest: (sourceKey) =>
      Effect.succeed(
        manifests.get(sourceKey) ?? {
          commitSha: null,
          entries: {},
          sourceKey,
        }
      ),
    manifests,
    saveManifest: (manifest) =>
      Effect.sync(() => {
        manifests.set(manifest.sourceKey, manifest);
      }),
    tombstoneDocument: (tombstone) =>
      Effect.sync(() => {
        tombstones.push(tombstone);
        documents.delete(tombstone.documentId);
      }),
    tombstones,
    upsertDocument: (document) =>
      Effect.sync(() => {
        documents.set(document.documentId, document);
      }),
  };
};

const lineCount = (text: string): number => {
  if (text.length === 0) {
    return 0;
  }
  const newlines = text.split("\n").length - 1;
  return text.endsWith("\n") ? newlines : newlines + 1;
};

const buildGitDocument = (
  resolved: ResolvedGitSourceConfig,
  op: Extract<GitSyncOp, { kind: "added" | "modified" | "renamed" }>,
  assessment: Extract<BlobAssessment, { kind: "text" }>,
  commitSha: string
): Effect.Effect<GitSourceDocument, GitSourceError> =>
  Effect.gen(function* build() {
    const filePath = primaryPath(op);
    const previous = op.kind === "added" ? undefined : op.previous;
    const classification = classifyContent(filePath);
    const firstCommitSha = previous?.firstCommitSha ?? commitSha;
    // A renamed path is a new document; lineage lives in renamedFrom/previous*.
    const version =
      op.kind === "renamed" || previous === undefined
        ? 1
        : previous.version + 1;
    const url = yield* canonicalSourceUrl(
      resolved.repositoryUrl,
      commitSha,
      filePath
    );
    return {
      blobHash: op.blobHash,
      commitSha,
      contentHash: assessment.contentHash,
      contentKind: classification.contentKind,
      documentId: documentIdFor(resolved.namespace, filePath),
      externalId: filePath,
      firstCommitSha,
      language: classification.language,
      lineRange: { end: lineCount(assessment.text), start: 1 },
      namespace: resolved.namespace,
      path: filePath,
      previousBlobHash: previous?.blobHash ?? null,
      previousContentHash: previous?.contentHash ?? null,
      ref: resolved.ref,
      renamedFrom: op.kind === "renamed" ? op.fromPath : null,
      repositoryUrl: resolved.repositoryUrl,
      source: GIT_SOURCE_KIND,
      text: assessment.text,
      title: firstMarkdownHeading(assessment.text) ?? path.basename(filePath),
      url,
      version,
    };
  });

const manifestEntryOf = (document: GitSourceDocument): GitManifestEntry => ({
  blobHash: document.blobHash,
  contentHash: document.contentHash,
  documentId: document.documentId,
  firstCommitSha: document.firstCommitSha,
  path: document.path,
  version: document.version,
});

const tombstoneOf = (
  previous: GitManifestEntry | null,
  documentId: string,
  externalId: string,
  namespace: string,
  commitSha: string,
  renamedTo: string | null
): GitTombstone => ({
  blobHash: previous?.blobHash ?? null,
  contentHash: previous?.contentHash ?? null,
  documentId: previous?.documentId ?? documentId,
  externalId,
  namespace,
  renamedTo,
  tombstoneCommitSha: commitSha,
  version: previous?.version ?? null,
});

export interface GitTreeFilter {
  readonly entries: readonly GitTreeEntry[];
  readonly excluded: number;
}

export const filterGitTree = (
  tree: readonly GitTreeEntry[],
  resolved: ResolvedGitSourceConfig
): GitTreeFilter => {
  const entries = tree.filter(
    (entry) =>
      testAnyPattern(resolved.include, entry.path) &&
      !testAnyPattern(resolved.exclude, entry.path) &&
      !(resolved.applyDefaultExcludes && isDefaultExcluded(entry.path))
  );
  return { entries, excluded: tree.length - entries.length };
};

export const GitSyncCountsSchema = Schema.Struct({
  added: Schema.Natural,
  deleted: Schema.Natural,
  modified: Schema.Natural,
  renamed: Schema.Natural,
  skippedBinary: Schema.Natural,
  skippedEmpty: Schema.Natural,
  skippedSecret: Schema.Natural,
  skippedTooLarge: Schema.Natural,
  unchanged: Schema.Natural,
});
export type GitSyncCounts = typeof GitSyncCountsSchema.Type;

export const GitSyncReportSchema = Schema.Struct({
  commitSha: ShaSchema,
  excluded: Schema.Natural,
  ops: Schema.Array(GitSyncOpSchema),
  scanned: Schema.Natural,
  sourceKey: Schema.NonEmptyString,
  ...GitSyncCountsSchema.fields,
});
export type GitSyncReport = typeof GitSyncReportSchema.Type;

interface AssessedOp {
  readonly assessment: BlobAssessment;
  readonly op: Extract<GitSyncOp, { kind: "added" | "modified" | "renamed" }>;
}

const assessOp = (
  repository: GitRepository,
  op: Extract<GitSyncOp, { kind: "added" | "modified" | "renamed" }>,
  maxBlobBytes: number
): Effect.Effect<AssessedOp, GitSourceError> =>
  Effect.gen(function* assess() {
    if (op.size !== null && op.size > maxBlobBytes) {
      return { assessment: { kind: "too-large" }, op };
    }
    const blob = yield* repository.readBlob(op.blobHash);
    return {
      assessment: assessBlob(primaryPath(op), blob, maxBlobBytes),
      op,
    };
  });

/**
 * Blobs are read in a bounded window and each document is written as soon as
 * its batch is read, so memory stays bounded however large the change.
 * Writes follow the deterministic op order, so the manifest and report are
 * stable for a given commit.
 */
export const syncGitSource = (
  repository: GitRepository,
  store: GitSourceStore,
  config: GitSourceConfig
): Effect.Effect<GitSyncReport, GitSourceError> =>
  Effect.gen(function* sync() {
    const resolved = yield* resolveGitSourceConfig(config);
    const sourceKey = deriveSourceKey(resolved);
    const resolvedCommit = yield* repository.resolveCommit(resolved.ref);
    const commitSha = yield* decodeOr(
      ShaSchema,
      resolvedCommit,
      "repository",
      "the repository returned an invalid commit sha"
    );
    const tree = yield* repository.listBlobs(commitSha);
    const { entries: keptEntries, excluded } = filterGitTree(tree, resolved);
    const manifest = yield* store.loadManifest(sourceKey);
    const liveDocuments =
      manifest.commitSha === null && store.listLiveExternalIds !== undefined
        ? yield* store.listLiveExternalIds(resolved.namespace)
        : [];
    const liveByPath = new Map<string, string>();
    const liveByDocumentId = new Map<string, string>();
    for (const entry of liveDocuments) {
      if (typeof entry === "string") {
        liveByPath.set(entry, documentIdFor(resolved.namespace, entry));
      } else {
        liveByPath.set(entry.externalId, entry.documentId);
        liveByDocumentId.set(entry.documentId, entry.externalId);
      }
    }
    const ops = yield* planGitSource(
      manifest,
      keptEntries,
      resolved.namespace,
      liveDocuments
    );
    const changed = ops.filter((op) => op.kind !== "unchanged");
    const counts = {
      added: 0,
      deleted: 0,
      modified: 0,
      renamed: 0,
      skippedBinary: 0,
      skippedEmpty: 0,
      skippedSecret: 0,
      skippedTooLarge: 0,
      unchanged: ops.length - changed.length,
    };
    const nextEntries = new Map<string, GitManifestEntry>(
      Object.entries(manifest.entries)
    );
    const tombstones: GitTombstone[] = [];
    const reads = changed.filter(
      (
        op
      ): op is Extract<GitSyncOp, { kind: "added" | "modified" | "renamed" }> =>
        op.kind !== "deleted"
    );
    const skipCount = (assessment: BlobAssessment): void => {
      if (assessment.kind === "binary") {
        counts.skippedBinary += 1;
      } else if (assessment.kind === "empty") {
        counts.skippedEmpty += 1;
      } else if (assessment.kind === "secret") {
        counts.skippedSecret += 1;
      } else if (assessment.kind === "too-large") {
        counts.skippedTooLarge += 1;
      }
    };
    for (let start = 0; start < reads.length; start += SYNC_READ_CONCURRENCY) {
      const batch = reads.slice(start, start + SYNC_READ_CONCURRENCY);
      const assessed = yield* Effect.forEach(
        batch,
        (op) => assessOp(repository, op, resolved.maxBlobBytes),
        { concurrency: SYNC_READ_CONCURRENCY }
      );
      for (const { assessment, op } of assessed) {
        if (assessment.kind !== "text") {
          skipCount(assessment);
          if (op.kind === "modified") {
            // Tombstone so the last text version stops serving.
            tombstones.push(
              tombstoneOf(
                op.previous,
                op.documentId,
                op.path,
                resolved.namespace,
                commitSha,
                null
              )
            );
            nextEntries.delete(op.path);
          } else if (
            op.kind === "added" &&
            (liveByPath.has(op.path) || liveByDocumentId.has(op.documentId))
          ) {
            // Fresh-manifest replay: path was live before, now skipped as non-text.
            tombstones.push(
              tombstoneOf(
                null,
                liveByPath.get(op.path) ?? op.documentId,
                liveByDocumentId.get(op.documentId) ?? op.path,
                resolved.namespace,
                commitSha,
                null
              )
            );
            nextEntries.delete(op.path);
          }
          continue;
        }
        const document = yield* buildGitDocument(
          resolved,
          op,
          assessment,
          commitSha
        );
        yield* store.upsertDocument(document);
        nextEntries.set(document.path, manifestEntryOf(document));
        if (op.kind === "renamed") {
          tombstones.push(
            tombstoneOf(
              op.previous,
              op.previous.documentId,
              op.fromPath,
              resolved.namespace,
              commitSha,
              op.toPath
            )
          );
          nextEntries.delete(op.fromPath);
          counts.renamed += 1;
        } else if (op.kind === "added") {
          counts.added += 1;
        } else {
          counts.modified += 1;
        }
      }
    }
    for (const op of changed) {
      if (op.kind !== "deleted") {
        continue;
      }
      tombstones.push(
        tombstoneOf(
          op.previous,
          op.documentId,
          op.path,
          resolved.namespace,
          commitSha,
          null
        )
      );
      nextEntries.delete(op.path);
      counts.deleted += 1;
    }
    for (const tombstone of tombstones) {
      yield* store.tombstoneDocument(tombstone);
    }
    yield* store.saveManifest({
      commitSha,
      entries: Object.fromEntries(nextEntries),
      sourceKey,
    });
    return {
      ...counts,
      commitSha,
      excluded,
      ops: changed,
      scanned: keptEntries.length,
      sourceKey,
    };
  });
