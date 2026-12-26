/**
 * Which source URLs ingest will clone or fetch. Ingest holds a GitHub PAT
 * and has public egress, so a caller with the ingest token must not be able
 * to point it at another host, plain http, or the local filesystem.
 */

import { Data, Result, Schema } from "effect";

// The ways a source-url check can fail. `prefix` names a configured allowlist
// entry that is not a normalized https prefix; no other shape is refused.
export const SourceUrlErrorKindSchema = Schema.Literals(["prefix"]);
export type SourceUrlErrorKind = typeof SourceUrlErrorKindSchema.Type;

export class SourceUrlError extends Data.TaggedError("SourceUrlError")<{
  readonly kind: SourceUrlErrorKind;
  readonly message: string;
}> {}

export const sourceUrlError = (
  kind: SourceUrlErrorKind,
  message: string
): SourceUrlError => new SourceUrlError({ kind, message });

export const DEFAULT_SOURCE_URL_PREFIXES: readonly string[] = [
  "https://github.com/",
];

// A prefix without its trailing slash would admit look-alike hosts such as
// github.com.example.net, and a host that does not round-trip through `URL`
// would admit dot segments or case tricks.
const isNormalizedHttpsPrefix = (prefix: string): boolean => {
  if (!prefix.endsWith("/")) {
    return false;
  }
  try {
    const { href } = new URL(prefix);
    return href.startsWith("https://") && href === prefix;
  } catch {
    return false;
  }
};

const SourceUrlPrefixSchema = Schema.String.check(
  Schema.makeFilter(isNormalizedHttpsPrefix, {
    expected: 'a normalized https URL ending in "/"',
  })
);

const decodePrefix = Schema.decodeUnknownResult(SourceUrlPrefixSchema);

/** `KNOWLEDGE_INGEST_SOURCE_URL_PREFIXES`: comma-separated https prefixes. */
export const sourceUrlPrefixesFromEnv = (
  env: Record<string, string | undefined>
): string[] => {
  const raw = env.KNOWLEDGE_INGEST_SOURCE_URL_PREFIXES?.trim();
  if (raw === undefined || raw === "") {
    return [...DEFAULT_SOURCE_URL_PREFIXES];
  }
  const prefixes = raw
    .split(",")
    .map((prefix) => prefix.trim())
    .filter((prefix) => prefix.length > 0);
  for (const prefix of prefixes) {
    if (Result.isFailure(decodePrefix(prefix))) {
      throw sourceUrlError(
        "prefix",
        `KNOWLEDGE_INGEST_SOURCE_URL_PREFIXES entries must be normalized https URLs ending in "/", got ${JSON.stringify(prefix)}`
      );
    }
  }
  return prefixes;
};

/** Compared on the parsed URL, so dot segments and case can't sneak past. */
export const isAllowedSourceUrl = (
  raw: string,
  prefixes: readonly string[]
): boolean => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return false;
  }
  return prefixes.some((prefix) => url.href.startsWith(prefix));
};

/** GitHub `owner/name`, the only shape a `repo` field may take. */
export const GITHUB_REPO_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[\w.-]{1,100}$/u;

export const githubSyncRepositoryUrl = (source: {
  readonly repo: string | null;
  readonly url: string | null;
}): string | null => {
  const url = source.url?.trim();
  if (url) {
    return url;
  }
  const repo = source.repo?.trim();
  return repo && GITHUB_REPO_PATTERN.test(repo)
    ? `https://github.com/${repo}.git`
    : null;
};
