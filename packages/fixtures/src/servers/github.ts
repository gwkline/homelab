import { Effect } from "effect";
// The fixture GitHub API server: a small canned repo over the real
// wire formats — two issues, one of them secretly a pull request, two
// pull requests, two workflow runs — every object shaped exactly as the
// github package's boundary schemas decode. The per-machine world
// carries no GitHub objects; the repo's own pull requests stand in.
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

import type { Routes } from "./http.ts";

const ISSUE = {
  author_association: "OWNER",
  html_url: "https://github.com/gwkline/homelab/issues/578",
  labels: [{ name: "console" }],
  number: 578,
  state: "open",
  title: "Rebuild on Effect v4: the console",
  updated_at: "2026-12-08T10:00:00Z",
};
const ISSUE_AS_PR = {
  ...ISSUE,
  number: 579,
  pull_request: {},
  title: "Rebuild on Effect v4: the k8s boundary",
};
const PULL = {
  base: { ref: "main", sha: "464135d6a34b0c4e4b8e1a4b1c1c1c1c1c1c1c" },
  created_at: "2026-12-08T09:00:00Z",
  draft: false,
  head: {
    ref: "effect-v4-rebuild",
    sha: "b4555486a34b0c4e4b8e1a4b1c1c1c1c1c1c1c",
  },
  html_url: "https://github.com/gwkline/homelab/pull/578",
  labels: [{ name: "console" }],
  merge_commit_sha: null,
  merged_at: null,
  number: 578,
  state: "open",
  title: "Rebuild on Effect v4: the console",
  updated_at: "2026-12-08T10:00:00Z",
  user: { login: "gwkline" },
};
const RUN = {
  conclusion: "success",
  created_at: "2026-12-08T09:00:00Z",
  display_title: "ci",
  event: "push",
  head_branch: "effect-v4-rebuild",
  head_sha: "b4555486a34b0c4e4b8e1a4b1c1c1c1c1c1c1c",
  html_url: "https://github.com/gwkline/homelab/actions/runs/1234567890",
  id: 1_234_567_890,
  name: "ci",
  path: ".github/workflows/ci.yaml",
  run_attempt: 1,
  run_number: 1200,
  status: "completed",
  updated_at: "2026-12-08T10:00:00Z",
  workflow_id: 42,
};

const answer =
  (body: unknown) =>
  (
    _request: HttpServerRequest.HttpServerRequest
  ): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
    Effect.succeed(HttpServerResponse.jsonUnsafe(body));

export const githubRoutes = (): Routes =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add(
        "GET",
        "/repos/:owner/:repo/issues",
        answer([ISSUE, ISSUE_AS_PR])
      );
      yield* router.add("GET", "/repos/:owner/:repo/pulls", answer([PULL]));
      yield* router.add(
        "GET",
        "/repos/:owner/:repo/actions/runs",
        answer({ total_count: 1, workflow_runs: [RUN] })
      );
    })
  );
