import { Effect, Schema } from "effect";

import type { GitHubError } from "./client/errors.ts";
import { githubError } from "./client/errors.ts";
import type { GitHubList, GitHubResponse } from "./client/github.ts";
import { GitHub } from "./client/github.ts";

// Responses keep GitHub's wire names: this is the faithful endpoint layer,
// and shaping a version into a console view is the consumer's job.

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const PageSize = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);
const Owner = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]*$/u)
);
// A container package name is a slash-separated path. Each segment must
// start with a letter or digit so an encoded name can never become a path
// traversal.
const PackageName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u)
);

export const GitHubOwnerKind = Schema.Literals(["organization", "user"]);
export type GitHubOwnerKind = typeof GitHubOwnerKind.Type;
const OwnerTypeJson = Schema.Struct({
  type: Schema.Literals(["Organization", "User"]),
});

export const ContainerPackageVisibility = Schema.Literals([
  "internal",
  "private",
  "public",
]);
export type ContainerPackageVisibility = typeof ContainerPackageVisibility.Type;
export const ContainerPackage = Schema.Struct({
  created_at: Schema.String,
  html_url: Schema.String,
  id: PositiveInt,
  name: Schema.String,
  package_type: Schema.Literals(["container"]),
  updated_at: Schema.String,
  url: Schema.String,
  visibility: ContainerPackageVisibility,
});
export type ContainerPackage = typeof ContainerPackage.Type;

export const ContainerPackageVersion = Schema.Struct({
  created_at: Schema.String,
  html_url: Schema.NullOr(Schema.String),
  id: PositiveInt,
  metadata: Schema.Struct({
    container: Schema.Struct({ tags: Schema.Array(Schema.String) }),
    package_type: Schema.Literals(["container"]),
  }),
  // A version's name is the image digest, e.g. sha256:<hex>.
  name: Schema.String,
  updated_at: Schema.String,
  url: Schema.String,
});
export type ContainerPackageVersion = typeof ContainerPackageVersion.Type;

export interface OwnerQuery {
  readonly owner: string;
}

export interface ContainerPackagesQuery extends OwnerQuery {
  readonly etag?: string | null;
  readonly maxPages?: number;
  readonly ownerKind: GitHubOwnerKind;
  readonly perPage?: number;
  readonly visibility?: ContainerPackageVisibility;
}

export interface ContainerVersionsQuery extends OwnerQuery {
  readonly etag?: string | null;
  readonly maxPages?: number;
  readonly ownerKind: GitHubOwnerKind;
  readonly packageName: string;
  readonly perPage?: number;
}

export interface ContainerVersionQuery extends OwnerQuery {
  readonly ownerKind: GitHubOwnerKind;
  readonly packageName: string;
  readonly versionId: number;
}

const DEFAULT_PER_PAGE = 100;

const decodeInput = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  value: unknown,
  message: string
): Effect.Effect<S["Type"], GitHubError> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => githubError("config", message))
  );

const perPageOf = (
  requested: number | undefined
): Effect.Effect<number, GitHubError> =>
  requested === undefined
    ? Effect.succeed(DEFAULT_PER_PAGE)
    : decodeInput(
        PageSize,
        requested,
        "the page size must be between 1 and 100"
      );

const queryOf = (
  perPage: number,
  extra: Readonly<Record<string, string | undefined>>
): Record<string, string> => {
  const query: Record<string, string> = { per_page: String(perPage) };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) {
      query[key] = value;
    }
  }
  return query;
};

const ownerBase = (kind: GitHubOwnerKind, owner: string): string =>
  kind === "organization" ? `/orgs/${owner}` : `/users/${owner}`;

const packagesPath = (kind: GitHubOwnerKind, owner: string): string =>
  `${ownerBase(kind, owner)}/packages`;

const versionsPath = (
  kind: GitHubOwnerKind,
  owner: string,
  packageName: string
): string =>
  `${packagesPath(kind, owner)}/container/${encodeURIComponent(packageName)}/versions`;

// The old GHCR retention script asks the user endpoint whether the owner is
// an organization, because the package endpoints differ by that answer.
export const getOwnerKind = (
  input: OwnerQuery
): Effect.Effect<GitHubOwnerKind, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const owner = yield* decodeInput(
      Owner,
      input.owner,
      "the owner must be a GitHub login"
    );
    const response = yield* github.request(
      { etag: null, method: "GET", path: `/users/${owner}` },
      OwnerTypeJson
    );
    if (response.body === null) {
      return yield* githubError("decode", "GitHub API returned an empty owner");
    }
    return response.body.type === "Organization" ? "organization" : "user";
  });

export const listContainerPackages = (
  input: ContainerPackagesQuery
): Effect.Effect<GitHubList<ContainerPackage>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const owner = yield* decodeInput(
      Owner,
      input.owner,
      "the owner must be a GitHub login"
    );
    const kind = yield* decodeInput(
      GitHubOwnerKind,
      input.ownerKind,
      "the owner kind must be organization or user"
    );
    const visibility =
      input.visibility === undefined
        ? undefined
        : yield* decodeInput(
            ContainerPackageVisibility,
            input.visibility,
            "the visibility is not one GitHub reports"
          );
    const perPage = yield* perPageOf(input.perPage);
    return yield* github.list(
      {
        method: "GET",
        path: packagesPath(kind, owner),
        query: queryOf(perPage, {
          package_type: "container",
          visibility,
        }),
        ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
        ...(input.etag === undefined ? {} : { etag: input.etag }),
      },
      ContainerPackage
    );
  });

export const listContainerVersions = (
  input: ContainerVersionsQuery
): Effect.Effect<GitHubList<ContainerPackageVersion>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const owner = yield* decodeInput(
      Owner,
      input.owner,
      "the owner must be a GitHub login"
    );
    const kind = yield* decodeInput(
      GitHubOwnerKind,
      input.ownerKind,
      "the owner kind must be organization or user"
    );
    const packageName = yield* decodeInput(
      PackageName,
      input.packageName,
      "the package name must be a lowercase container path"
    );
    const perPage = yield* perPageOf(input.perPage);
    return yield* github.list(
      {
        method: "GET",
        path: versionsPath(kind, owner, packageName),
        query: queryOf(perPage, {}),
        ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
        ...(input.etag === undefined ? {} : { etag: input.etag }),
      },
      ContainerPackageVersion
    );
  });

export const getContainerVersion = (
  input: ContainerVersionQuery
): Effect.Effect<
  GitHubResponse<ContainerPackageVersion>,
  GitHubError,
  GitHub
> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const owner = yield* decodeInput(
      Owner,
      input.owner,
      "the owner must be a GitHub login"
    );
    const kind = yield* decodeInput(
      GitHubOwnerKind,
      input.ownerKind,
      "the owner kind must be organization or user"
    );
    const packageName = yield* decodeInput(
      PackageName,
      input.packageName,
      "the package name must be a lowercase container path"
    );
    const versionId = yield* decodeInput(
      PositiveInt,
      input.versionId,
      "the version id must be a positive integer"
    );
    return yield* github.request(
      {
        method: "GET",
        path: `${versionsPath(kind, owner, packageName)}/${versionId}`,
      },
      ContainerPackageVersion
    );
  });

export const deleteContainerVersion = (
  input: ContainerVersionQuery
): Effect.Effect<GitHubResponse<null>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const owner = yield* decodeInput(
      Owner,
      input.owner,
      "the owner must be a GitHub login"
    );
    const kind = yield* decodeInput(
      GitHubOwnerKind,
      input.ownerKind,
      "the owner kind must be organization or user"
    );
    const packageName = yield* decodeInput(
      PackageName,
      input.packageName,
      "the package name must be a lowercase container path"
    );
    const versionId = yield* decodeInput(
      PositiveInt,
      input.versionId,
      "the version id must be a positive integer"
    );
    return yield* github.requestVoid({
      method: "DELETE",
      path: `${versionsPath(kind, owner, packageName)}/${versionId}`,
    });
  });
