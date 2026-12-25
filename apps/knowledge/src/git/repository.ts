import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Schema } from "effect";

import {
  GitPlumbing,
  GitTokenSchema,
  normalizeRepositoryUrl,
} from "./plumbing.ts";
import {
  GitObjectShaSchema,
  GitRefSchema,
  gitSourceError,
  resolveGitSourceConfig,
  syncGitSource,
} from "./sync.ts";
import type { GitRepository, GitSourceConfig, GitSourceStore } from "./sync.ts";

export const GitRepositoryLive = GitPlumbing.layer.pipe(
  Layer.provide(ProcessLive),
  Layer.provideMerge(NodeServices.layer)
);

export const GIT_SOURCE_TOKEN_ENV = "GIT_SOURCE_TOKEN";
export const GIT_SOURCE_TOKEN_FILE_ENV = "GIT_SOURCE_TOKEN_FILE";

const decodeToken = (token: string) =>
  Schema.decodeEffect(GitTokenSchema)(token).pipe(
    Effect.mapError(() =>
      gitSourceError(
        "config",
        "token must be a whitespace-free string (8-512 chars)"
      )
    )
  );

export const resolveGitSourceTokenFromEnv = Effect.fnUntraced(
  function* resolveToken(env: NodeJS.ProcessEnv = process.env) {
    const filePath = env[GIT_SOURCE_TOKEN_FILE_ENV];
    if (filePath !== undefined && filePath !== "") {
      const fs = yield* FileSystem.FileSystem;
      const contents = yield* fs
        .readFileString(filePath)
        .pipe(
          Effect.mapError(() =>
            gitSourceError(
              "config",
              `cannot read ${GIT_SOURCE_TOKEN_FILE_ENV} ${JSON.stringify(filePath)}`
            )
          )
        );
      const token = contents.trim();
      if (token === "") {
        return yield* gitSourceError(
          "config",
          `${GIT_SOURCE_TOKEN_FILE_ENV} ${JSON.stringify(filePath)} is empty`
        );
      }
      return yield* decodeToken(token);
    }
    const raw = env[GIT_SOURCE_TOKEN_ENV];
    return raw === undefined || raw === "" ? null : yield* decodeToken(raw);
  }
);

interface OpenGitRepositoryOptions {
  readonly cacheDir?: string | null;
  readonly refresh?: boolean;
  readonly repositoryUrl: string;
  readonly token?: string | null;
}

const repositoryFailure = (operation: string) => () =>
  gitSourceError("repository", `git ${operation} failed`);

export const openGitRepository = Effect.fnUntraced(function* openRepository(
  options: OpenGitRepositoryOptions
) {
  const git = yield* GitPlumbing;
  const fs = yield* FileSystem.FileSystem;
  const repositoryUrl = yield* normalizeRepositoryUrl(
    options.repositoryUrl
  ).pipe(Effect.mapError((error) => gitSourceError("config", error.message)));
  const cacheDir =
    options.cacheDir ?? path.join(tmpdir(), "knowledge-git-source");
  yield* fs
    .makeDirectory(cacheDir, { recursive: true })
    .pipe(
      Effect.mapError(() =>
        gitSourceError("repository", "cannot create the git cache directory")
      )
    );
  const directory = path.join(
    cacheDir,
    createHash("sha1").update(repositoryUrl).digest("hex").slice(0, 20)
  );
  const token = options.token ?? (yield* resolveGitSourceTokenFromEnv());
  const sshCommand = process.env["GIT_SSH_COMMAND"];
  const context = {
    directory,
    maxOutputBytes: 64 * 1024 * 1024,
    repositoryUrl,
    timeoutMs: 300_000,
    ...(token === null ? {} : { token }),
    ...(sshCommand === undefined ? {} : { sshCommand }),
  };
  const cloned = yield* fs
    .exists(path.join(directory, "HEAD"))
    .pipe(
      Effect.mapError(() =>
        gitSourceError("repository", "cannot inspect the git cache")
      )
    );
  if (!cloned) {
    yield* git.clone(context).pipe(Effect.mapError(repositoryFailure("clone")));
  } else if (options.refresh !== false) {
    yield* git.fetch(context).pipe(Effect.mapError(repositoryFailure("fetch")));
  }

  const repository: GitRepository = {
    findBlob: (commitSha, filePath) =>
      git
        .lsTree({
          ...context,
          env: { GIT_LITERAL_PATHSPECS: "1" },
          paths: [filePath],
          treeish: commitSha,
        })
        .pipe(
          Effect.mapError(repositoryFailure("ls-tree")),
          Effect.map(
            (entries) =>
              entries.find((entry) => entry.path === filePath) ?? null
          )
        ),
    listBlobs: (commitSha) =>
      git
        .lsTree({ ...context, treeish: commitSha })
        .pipe(Effect.mapError(repositoryFailure("ls-tree"))),
    readBlob: Effect.fnUntraced(function* readBlob(blobHash) {
      const object = yield* Schema.decodeEffect(GitObjectShaSchema)(
        blobHash
      ).pipe(
        Effect.mapError(() => gitSourceError("config", "invalid blob sha"))
      );
      const result = yield* git
        .catFile({ ...context, object, type: "blob" })
        .pipe(Effect.mapError(repositoryFailure("cat-file")));
      if (result.stdoutBytes === undefined) {
        return yield* gitSourceError(
          "repository",
          "git cat-file did not return blob bytes"
        );
      }
      return result.stdoutBytes;
    }),
    resolveCommit: Effect.fnUntraced(function* resolveCommit(ref) {
      const validRef = yield* Schema.decodeEffect(GitRefSchema)(ref).pipe(
        Effect.mapError(() => gitSourceError("config", "invalid git ref"))
      );
      const revParse = (candidate: string) =>
        git
          .revParseCommit({ ...context, candidate })
          .pipe(Effect.mapError(repositoryFailure("rev-parse")));
      // A refresh updates remote tracking refs, not the bare clone's heads.
      const fromOrigin = yield* revParse(
        `refs/remotes/origin/${validRef}^{commit}`
      );
      const commit = fromOrigin ?? (yield* revParse(`${validRef}^{commit}`));
      if (commit === null) {
        return yield* gitSourceError(
          "repository",
          `git ref ${JSON.stringify(ref)} not found in ${repositoryUrl}`
        );
      }
      return commit;
    }),
  };
  return repository;
});

export const syncGitRepository = Effect.fnUntraced(function* syncRepository(
  store: GitSourceStore,
  config: GitSourceConfig
) {
  const resolved = yield* resolveGitSourceConfig(config);
  const repository = yield* openGitRepository(resolved);
  return yield* syncGitSource(repository, store, resolved);
});
