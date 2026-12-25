/**
 * Single-blob fetch for `github` document jobs. Shares the git-source clone
 * cache and `assessBlob` gate with sync, so empty, oversized, secret, or
 * binary blobs fail loudly instead of being ingested.
 */

import { Data, Effect, Result, Schema } from "effect";

import {
  GitRepositoryLive,
  openGitRepository,
} from "../../src/git/repository.ts";
import {
  assessBlob,
  classifyContent,
  DEFAULT_MAX_BLOB_BYTES,
  documentIdFor,
} from "../../src/git/sync.ts";
import type { ContentKind } from "../../src/git/sync.ts";

// The ways a single-blob read can fail to return text. `config` names a
// caller mistake, `repository` an answer git could not give, and `decode` a
// value that does not match this module's own contract.
export const GitFetchErrorKindSchema = Schema.Literals([
  "config",
  "repository",
  "decode",
]);
export type GitFetchErrorKind = typeof GitFetchErrorKindSchema.Type;

export class GitFetchError extends Data.TaggedError("GitFetchError")<{
  readonly kind: GitFetchErrorKind;
  readonly message: string;
}> {}

export const gitFetchError = (
  kind: GitFetchErrorKind,
  message: string
): GitFetchError => new GitFetchError({ kind, message });

const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0));

// A path is read literally, so glob characters are legal; only a NUL or a
// line break (which git would read as more than one path) is refused.
const GitPathSchema = Schema.String.check(
  Schema.isPattern(/^[^\0\r\n]{1,4096}$/u)
);

const GitRefSchema = Schema.NonEmptyString.check(Schema.isMaxLength(256));

const GitHubBlobRequestSchema = Schema.Struct({
  maxBlobBytes: Schema.optionalKey(PositiveInteger),
  namespace: Schema.NonEmptyString,
  path: GitPathSchema,
  ref: GitRefSchema,
  repo: Schema.NullOr(Schema.String),
  repositoryUrl: Schema.NullOr(Schema.String),
});
export type GitHubBlobRequest = typeof GitHubBlobRequestSchema.Type;

export const GitHubBlobSchema = Schema.Struct({
  /** The commit actually read (pinned provenance for the fetched text). */
  commitSha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  /** Deterministic document id for (namespace, path). */
  documentId: Schema.NonEmptyString,
  /** Chunker format for the path (extension → markdown/code/text). */
  format: Schema.Literals(["code", "markdown", "text"]),
  /** Decoded UTF-8 text of the blob. */
  text: Schema.String,
});
export type GitHubBlob = typeof GitHubBlobSchema.Type;

const decodeRequest = Schema.decodeUnknownResult(GitHubBlobRequestSchema);
const decodeBlob = Schema.decodeUnknownResult(GitHubBlobSchema);

const normalizeUrl = (request: {
  repo: string | null;
  repositoryUrl: string | null;
}): string => {
  const repositoryUrl = request.repositoryUrl?.trim() ?? "";
  if (repositoryUrl !== "") {
    return repositoryUrl;
  }
  const repo = request.repo?.trim() ?? "";
  if (repo !== "") {
    return `https://github.com/${repo}`;
  }
  throw gitFetchError(
    "config",
    "git-fetch: no repository URL (source.url or source.repo required)"
  );
};

/** Read one path at one ref. Rejects with a short reason on every bad path. */
export const readGitHubBlob = async (
  request: GitHubBlobRequest
): Promise<GitHubBlob> => {
  const decoded = decodeRequest(request);
  if (Result.isFailure(decoded)) {
    throw gitFetchError("decode", "the git fetch request did not decode");
  }
  const input = decoded.success;
  const repositoryUrl = normalizeUrl(input);
  const maxBlobBytes = input.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const fetched = await Effect.runPromise(
    Effect.gen(function* read() {
      const repository = yield* openGitRepository({ repositoryUrl });
      const commitSha = yield* repository.resolveCommit(input.ref);
      const entry = yield* repository.findBlob(commitSha, input.path);
      if (entry === null) {
        return yield* gitFetchError(
          "repository",
          `git-fetch: path ${JSON.stringify(input.path)} not found at ${input.ref}`
        );
      }
      const assessment =
        entry.size !== null && entry.size > maxBlobBytes
          ? { kind: "too-large" as const }
          : assessBlob(
              input.path,
              yield* repository.readBlob(entry.blobHash),
              maxBlobBytes
            );
      return { assessment, commitSha };
    }).pipe(Effect.provide(GitRepositoryLive))
  );
  const { assessment, commitSha } = fetched;
  if (assessment.kind !== "text") {
    throw gitFetchError(
      "repository",
      `git-fetch: ${input.path} is not ingestable text (${assessment.kind})`
    );
  }
  const format: ContentKind = classifyContent(input.path).contentKind;
  const blob = decodeBlob({
    commitSha,
    documentId: documentIdFor(input.namespace, input.path),
    format,
    text: assessment.text,
  });
  if (Result.isFailure(blob)) {
    throw gitFetchError("decode", "the fetched blob did not decode");
  }
  return blob.success;
};
