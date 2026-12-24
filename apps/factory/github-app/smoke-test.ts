import { NodeServices } from "@effect/platform-node";
import { GitHub } from "@homelab/github/client/github";
import { GitHubLive } from "@homelab/github/client/live";
import { GitHubToken } from "@homelab/github/client/token";
import { Clock, Console, Effect, FileSystem, Layer, Ref, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { mintInstallationToken } from "./mint.ts";

const usage = "usage: smoke-test [owner/repo issue] (or set REPO and ISSUE)";
const permissions = {
  contents: "write",
  issues: "read",
  metadata: "read",
} as const;

export const resolveSmokeToken = Effect.fnUntraced(function* resolveToken(
  env: NodeJS.ProcessEnv
) {
  if (env.GH_TOKEN) {
    yield* Console.log("[smoke] using GH_TOKEN from environment");
    return env.GH_TOKEN;
  }
  if (env.GH_TOKEN_FILE) {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs
      .readFileString(env.GH_TOKEN_FILE)
      .pipe(Effect.option);
    if (file._tag === "Some") {
      const token = file.value.trim();
      if (token.length === 0) {
        return yield* Effect.fail(new Error("GH_TOKEN_FILE is empty"));
      }
      yield* Console.log("[smoke] using token from GH_TOKEN_FILE");
      return token;
    }
  }
  yield* Console.log(
    "[smoke] minting a short-lived installation token via mint.ts"
  );
  return (yield* mintInstallationToken(permissions)).token;
});

const issueBody = Schema.Struct({ number: Schema.Number });
const repoBody = Schema.Struct({ default_branch: Schema.NonEmptyString });
const refBody = Schema.Struct({
  object: Schema.Struct({ sha: Schema.NonEmptyString }),
});

const branchPath = (branch: string): string =>
  branch.split("/").map(encodeURIComponent).join("/");

const smokeInput = (args: readonly string[], env: NodeJS.ProcessEnv) =>
  Effect.gen(function* parseSmokeInput() {
    const repo = args[0] || env.REPO;
    const issue = args[1] || env.ISSUE;
    if (
      args.length > 2 ||
      !repo ||
      !/^[\w-]+\/[\w.-]+$/u.test(repo) ||
      !issue ||
      !/^[1-9]\d*$/u.test(issue)
    ) {
      return yield* Effect.fail(new Error(usage));
    }
    return { issue, repo };
  });

export const runSmokeTest = ({
  issue,
  repo,
}: {
  issue: string;
  repo: string;
}) =>
  Effect.scoped(
    Effect.gen(function* issueAndBranchSmoke() {
      const api = yield* GitHub;
      const root = `/repos/${repo}`;
      const issueResponse = yield* api.request(
        { method: "GET", path: `${root}/issues/${issue}` },
        issueBody
      );
      const number = issueResponse.body?.number;
      if (String(number) !== issue) {
        return yield* Effect.fail(
          new Error(
            `issue read returned #${number ?? "unknown"}, expected #${issue}`
          )
        );
      }
      yield* Console.log(`[smoke] ok: read issue ${repo}#${issue}`);

      const repository = yield* api.request(
        { method: "GET", path: root },
        repoBody
      );
      const base = repository.body?.default_branch;
      if (!base) {
        return yield* Effect.fail(new Error("empty default branch"));
      }
      const head = yield* api.request(
        { method: "GET", path: `${root}/git/ref/heads/${branchPath(base)}` },
        refBody
      );
      const sha = head.body?.object.sha;
      if (!sha) {
        return yield* Effect.fail(new Error("empty base sha"));
      }
      yield* Console.log(`[smoke] ok: default branch ${base} @ ${sha}`);

      const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const branch = `factory/app-smoke-${seconds}`;
      const remove = api.requestVoid({
        method: "DELETE",
        path: `${root}/git/refs/heads/${branch}`,
      });
      const deleted = yield* Ref.make(false);
      yield* Effect.acquireRelease(
        api.requestVoid({
          body: { ref: `refs/heads/${branch}`, sha },
          method: "POST",
          path: `${root}/git/refs`,
        }),
        () =>
          Ref.get(deleted).pipe(
            Effect.flatMap((done) =>
              done
                ? Effect.void
                : remove.pipe(
                    Effect.matchEffect({
                      onFailure: () =>
                        Console.error(
                          `[smoke] WARN: could not delete ${branch} — remove it manually`
                        ),
                      onSuccess: () =>
                        Console.log(`[smoke] cleaned up branch ${branch}`),
                    })
                  )
            )
          )
      );
      yield* Console.log(`[smoke] ok: created branch ${branch}`);
      yield* remove.pipe(
        Effect.andThen(Ref.set(deleted, true)),
        Effect.uninterruptible
      );

      const stillExists = yield* api
        .requestVoid({
          etag: null,
          method: "GET",
          path: `${root}/git/ref/heads/${branch}`,
        })
        .pipe(
          Effect.as(true),
          Effect.catch((error) =>
            error.status === 404 ? Effect.succeed(false) : Effect.fail(error)
          )
        );
      if (stillExists) {
        return yield* Effect.fail(
          new Error(`${branch} still exists after delete`)
        );
      }
      yield* Console.log(
        "[smoke] PASS: issue read + branch create/delete with a short-lived App token"
      );
    })
  );

export const smokeMain = (args: readonly string[], env: NodeJS.ProcessEnv) =>
  smokeInput(args, env).pipe(
    Effect.flatMap((input) =>
      runSmokeTest(input).pipe(
        Effect.provide(
          GitHubLive.pipe(
            Layer.provide(
              Layer.effect(
                GitHubToken,
                resolveSmokeToken(env).pipe(
                  Effect.map((token) =>
                    GitHubToken.of({ token: Effect.succeed(token) })
                  )
                )
              )
            ),
            Layer.provide(FetchHttpClient.layer)
          )
        ),
        Effect.provide(NodeServices.layer)
      )
    )
  );
