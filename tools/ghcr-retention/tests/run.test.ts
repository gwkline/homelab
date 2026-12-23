import { it } from "@effect/vitest";
/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import type {
  FakeGitHubAnswer,
  FakeGitHubHandler,
} from "../../../packages/github/src/client/fake.ts";
import { GitHubFake } from "../../../packages/github/src/client/fake.ts";
import type { GitHubRequest } from "../../../packages/github/src/client/github.ts";
import { RegistryFake } from "../src/fake.ts";
import { runRetention } from "../src/run.ts";

const NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-06-01T00:00:00Z"));

const digest = (n: number): string =>
  `sha256:${n.toString(16).padStart(64, "0")}`;

const versionJson = (id: number, name: string, tags: readonly string[]) => ({
  created_at: "2026-01-01T00:00:00Z",
  html_url: null,
  id,
  metadata: { container: { tags: [...tags] }, package_type: "container" },
  name,
  updated_at: "2026-01-01T00:00:00Z",
  url: `https://api.github.com/versions/${id}`,
});

const versions = [
  versionJson(1, digest(1), ["latest"]),
  versionJson(2, digest(2), ["sha-b"]),
  versionJson(3, digest(3), []),
];

const gitResult = (stdout: string, exitCode = 0): CommandResult => ({
  command: "git",
  exitCode,
  stderr: "",
  stdout,
});

const scriptFor = (files: string) => {
  const script = makeProcessScript();
  script.results.push(
    gitResult("git@github.com:gwkline/homelab.git\n"),
    gitResult(files),
    gitResult("", 1)
  );
  return { layer: makeProcessFake(script), script };
};

const githubHandler =
  (requests: GitHubRequest[]): FakeGitHubHandler =>
  (request) => {
    requests.push(request);
    if (request.path === "/users/gwkline") {
      const answer: FakeGitHubAnswer = {
        body: { type: "Organization" },
        status: 200,
      };
      return Effect.succeed(answer);
    }
    if (request.method === "GET" && request.path.endsWith("/versions")) {
      return Effect.succeed({ body: versions, status: 200 });
    }
    if (request.method === "DELETE") {
      return Effect.succeed({ status: 204 });
    }
    return Effect.succeed({ status: 404 });
  };

const run = (del: boolean, files = "apps/console/Dockerfile\n") => {
  const requests: GitHubRequest[] = [];
  const { layer } = scriptFor(files);
  return {
    effect: runRetention({ delete: del, keep: 1 }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layer,
          GitHubFake(githubHandler(requests)),
          RegistryFake(() => [])
        )
      )
    ),
    requests,
  };
};

it.effect("a dry run prints the plan and sends no delete", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { effect, requests } = run(false);
    const outcome = yield* effect;
    assert.deepEqual(outcome.lines, [
      "homelab/console: 3 versions, keep 2, delete 1",
    ]);
    assert.deepEqual(
      requests.filter((request) => request.method === "DELETE"),
      []
    );
  })
);

it.effect("--delete removes exactly the planned version", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { effect, requests } = run(true);
    const outcome = yield* effect;
    assert.deepEqual(outcome.lines, [
      "homelab/console: 3 versions, keep 2, delete 1",
      "homelab/console: deleted 1",
    ]);
    const deletes = requests.filter((request) => request.method === "DELETE");
    assert.deepEqual(
      deletes.map((request) => request.path),
      ["/orgs/gwkline/packages/container/homelab%2Fconsole/versions/3"]
    );
  })
);

it.effect("a package with no latest tag is not pruned", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { layer } = scriptFor("apps/console/Dockerfile\n");
    const outcome = yield* runRetention({ delete: true, keep: 1 }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layer,
          GitHubFake((request) =>
            Effect.succeed(
              request.path === "/users/gwkline"
                ? { body: { type: "Organization" }, status: 200 }
                : { body: [], status: 200 }
            )
          ),
          RegistryFake(() => [])
        )
      )
    );
    assert.deepEqual(outcome.lines, [
      "homelab/console: no latest tag; leaving it alone",
    ]);
  })
);

it.effect("a git failure stops the run with the git kind", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const script = makeProcessScript();
    script.results.push(gitResult("", 2));
    const error = yield* Effect.flip(
      runRetention({ delete: false, keep: 1 }).pipe(
        Effect.provide(
          Layer.mergeAll(
            makeProcessFake(script),
            GitHubFake(() => Effect.succeed({ status: 404 })),
            RegistryFake(() => [])
          )
        )
      )
    );
    assert.equal(error.kind, "git");
  })
);
