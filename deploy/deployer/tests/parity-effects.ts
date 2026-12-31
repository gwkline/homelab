import { appendFileSync } from "node:fs";

import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { DeployerReconciler } from "../src/deploy.ts";
import { commits, old, sha } from "./fake-command.ts";

const e2eRuns = (scenario: string) => {
  if (scenario === "e2e-invalid") {
    return { workflow_runs: null };
  }
  if (scenario === "e2e-missing") {
    return { workflow_runs: [] };
  }
  const dispatchConclusion =
    scenario === "e2e-newest-failed" ? "failure" : "success";
  let headConclusion = null;
  if (scenario === "e2e-head-green" || scenario.startsWith("release-")) {
    headConclusion = "success";
  } else if (scenario === "e2e-head-cancelled") {
    headConclusion = "cancelled";
  }
  return {
    workflow_runs: [
      {
        conclusion: "success",
        event: "pull_request",
        head_sha: commits[0],
        status: "completed",
      },
      {
        conclusion: headConclusion,
        event: "push",
        head_sha: commits[0],
        status:
          headConclusion || scenario.startsWith("e2e-head-")
            ? "completed"
            : "in_progress",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: commits[0],
        status: "completed",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: commits[1],
        status: "completed",
      },
      {
        conclusion: dispatchConclusion,
        event: "workflow_dispatch",
        head_sha: sha,
        status: "completed",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: sha,
        status: "completed",
      },
    ]
      .map((run, index) => ({ ...run, id: 100 - index }))
      .filter(
        (run) => scenario !== "e2e-head-missing" || run.head_sha !== commits[0]
      ),
  };
};

const releaseOutcomes: Readonly<Record<string, readonly string[]>> = {
  "release-rerun-failed": ["success", "failure"],
  "release-rerun-tied": ["success", "failure"],
  "release-rerun-tied-reversed": ["success", "failure"],
  "release-rerun-pending": ["success", "in_progress"],
  "release-rerun-cancelled": ["success", "cancelled"],
  "release-rerun-success": ["failure", "success"],
  "release-map-failed-refresh": ["success", "failure"],
  "release-pending": ["in_progress"],
  "release-cancelled": ["cancelled"],
  "release-failed": ["failure"],
  "release-missing": [],
};

const releaseRun = (commit: string, outcome: string, index: number) => ({
  // The title records the triggering SHA, not the release workflow's own HEAD.
  head_sha: "9".repeat(40),
  display_title: `release ${commit}`,
  event: "workflow_run",
  id: Number(commit[0]) * 10 + index,
  status: outcome === "in_progress" ? outcome : "completed",
  conclusion: outcome === "in_progress" ? null : outcome,
  updated_at: `2026-06-01T0${index}:00:00Z`,
});

const releaseRuns = (scenario: string) => [
  ...(releaseOutcomes[scenario] ?? ["success"]).map((outcome, index) => ({
    ...releaseRun(commits[0], outcome, index),
    ...(scenario.startsWith("release-rerun-tied")
      ? { updated_at: "2026-06-01T00:00:00Z" }
      : {}),
  })),
  ...(scenario === "release-inherited-rerun-failed"
    ? [releaseRun(sha, "success", 0), releaseRun(sha, "failure", 1)]
    : []),
  ...(scenario === "release-map-revert"
    ? [releaseRun(commits[3], "success", 0), releaseRun(sha, "success", 2)]
    : []),
  {
    head_sha: commits[0],
    display_title: "ignored CI run",
    event: "workflow_run",
    id: 99,
    status: "completed",
    conclusion: "success",
  },
];

const forbidden = () => new Response(null, { status: 403 });

// oxlint-disable-next-line complexity -- The fixture dispatches HTTP requests for all parity scenarios.
const fakeResponse = (
  method: string,
  url: string,
  headers: Headers,
  scenario: string,
  trace: string
): Response => {
  const accept = headers.get("accept");
  appendFileSync(
    trace,
    `${JSON.stringify({
      tool: "http",
      argv: [method, ...(accept ? [`Accept: ${accept}`] : []), url],
    })}\n`
  );
  if (url.includes("/actions/workflows/release.yaml/")) {
    if (scenario === "release-denied") {
      return forbidden();
    }
    const runs = releaseRuns(scenario);
    return Response.json({
      workflow_runs: scenario.endsWith("-reversed") ? runs.toReversed() : runs,
    });
  }
  if (url.includes("/actions/workflows/e2e.yaml/")) {
    if (scenario === "e2e-denied") {
      return forbidden();
    }
    const e2e = e2eRuns(scenario);
    if (scenario === "e2e-truncated") {
      return new Response('{"workflow_runs":[');
    }
    if (scenario === "e2e-full-page") {
      const runs = e2e.workflow_runs ?? [];
      return Response.json({
        workflow_runs: Array.from({ length: 100 }, (_, index) => ({
          ...runs[index % runs.length],
          display_title: "x".repeat(12_000),
        })),
      });
    }
    return Response.json(e2e);
  }
  if (url.startsWith("https://api.github.com/")) {
    if (scenario === "api-denied") {
      return forbidden();
    }
    const workflowRuns = [
      [commits[0], "in_progress", null],
      [commits[0], "completed", "success"],
      [commits[1], "completed", "failure"],
      [sha, "completed", "failure"],
      [sha, "completed", "success"],
      [commits[3], "completed", "cancelled"],
      [old, "completed", "success"],
    ].map(([head_sha, status, conclusion], index) => ({
      head_sha,
      id: 100 - index,
      status:
        scenario === "ci-null-status" && status === "in_progress"
          ? null
          : status,
      conclusion: scenario === "no-green" ? "failure" : conclusion,
    }));
    return Response.json({ workflow_runs: workflowRuns });
  }
  if (url.startsWith("https://ghcr.io/token?")) {
    return Response.json(
      scenario === "invalid-token" ? {} : { token: "fixture-anonymous-pull" }
    );
  }
  if (headers.get("authorization") !== "Bearer fixture-anonymous-pull") {
    return forbidden();
  }
  if (url.includes("/ops/manifests/release-")) {
    if (scenario === "release-map-missing") {
      return new Response(null, { status: 404 });
    }
    const worker =
      scenario === "release-map-failed-refresh" && !url.endsWith("-50-1")
        ? "f".repeat(64)
        : `${commits[3]}${"2".repeat(24)}`;
    return Response.json({
      annotations: {
        "io.homelab.release.revision": commits[0],
        "io.homelab.release.digests": JSON.stringify({
          "ghcr.io/gwkline/homelab/worker": `sha256:${worker}`,
        }),
      },
    });
  }
  if (url.includes("/tags/list")) {
    if (scenario === "registry-denied") {
      return forbidden();
    }
    if (scenario === "null-tags") {
      return Response.json({ tags: null });
    }
    if (scenario === "missing-tags") {
      return Response.json({});
    }
    if (scenario === "invalid-tags") {
      return Response.json({ tags: "sha-1111111" });
    }
    if (scenario === "invalid-link") {
      return Response.json(
        { tags: [] },
        {
          headers: { Link: '<https://example.com/registry>; rel="next"' },
        }
      );
    }
    const newer = [
      ...(scenario === "release-not-needed" ||
      scenario === "release-map-revert" ||
      scenario === "release-inherited-rerun-failed"
        ? []
        : ["sha-5555555"]),
      "sha-4444444",
      "sha-2222222",
    ];
    const rebuilt = url.includes("/worker/") && url.includes("last=");
    const page =
      !url.includes("last=") &&
      url.includes("/worker/") &&
      !url.includes("/factory/");
    let tags = newer;
    if (scenario === "empty-tags") {
      tags = [];
    } else if (!page && scenario !== "no-image") {
      tags = [...newer, rebuilt ? "sha-3333333" : "sha-1111111"];
      if (rebuilt && scenario === "release-inherited-rerun-failed") {
        tags.push("sha-1111111");
      }
    }
    return Response.json(
      { tags },
      {
        headers: page
          ? {
              LiNk: '</v2/gwkline/homelab/worker/tags/list?last=sha-2222222>; rel="next"',
            }
          : {},
      }
    );
  }
  if (url.includes("/manifests/")) {
    if (scenario === "digest-denied") {
      return forbidden();
    }
    return new Response(null, {
      headers:
        scenario === "no-digest"
          ? {}
          : {
              "Docker-Content-Digest":
                scenario === "invalid-digest"
                  ? "sha256:broken"
                  : `sha256:${(url.endsWith("3333333") ? "3" : "1").repeat(64)}`,
            },
    });
  }
  throw new Error(`unexpected HTTP request: ${method} ${url}`);
};

export const fixtureHttp = (scenario: string, trace: string) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          fakeResponse(
            request.method,
            url.href,
            new Headers(request.headers),
            scenario,
            trace
          )
        )
      )
    )
  );

export const withFixtureHttp = (scenario: string, trace: string) =>
  Effect.provide(fixtureHttp(scenario, trace));

const recordReconciliation = (
  trace: string,
  stage: string,
  manifests: readonly KubeObject[]
) =>
  appendFileSync(
    trace,
    `${JSON.stringify({ tool: "alchemy", argv: ["reconcile", stage], input: manifests })}\n`
  );

export const withFixtureReconciler = (
  reconciler: typeof DeployerReconciler,
  scenario: string,
  trace: string
) =>
  Effect.provideService(
    reconciler,
    (
      manifests: readonly KubeObject[],
      _work: string,
      stage: string,
      onlyLegacy: boolean
    ) =>
      Effect.gen(function* reconcileFixture() {
        if (onlyLegacy) {
          return;
        }
        const { err, ExitCode, out } = yield* Effect.promise(
          () => import("../src/shared.ts")
        );
        yield* Effect.sync(() => recordReconciliation(trace, stage, manifests));
        if (scenario === "apply-denied") {
          yield* err("fixture: apply forbidden\n");
          return yield* Effect.fail(new ExitCode(13));
        }
        yield* out("fixture: applied\n");
      })
  );
