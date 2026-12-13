import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { getWorkflowRun, listWorkflowRuns } from "../../actions.ts";
import { GitHubFake } from "../fake.ts";
import { startFakeGitHub } from "./fake-server.ts";
import { firstError } from "./helpers.ts";
import { session } from "./session.ts";

// A run as the REST endpoint returns it; a completed run still carries its
// conclusion, an in-progress one has none yet.
const run = (
  id: number,
  status = "completed",
  conclusion: string | null = "success"
) => ({
  conclusion,
  created_at: "2026-12-09T00:00:00Z",
  display_title: "ci",
  event: "push",
  head_branch: "main",
  head_sha: "a".repeat(40),
  html_url: `https://github.com/o/r/actions/runs/${id}`,
  id,
  name: "ci",
  path: ".github/workflows/ci.yaml",
  run_attempt: 1,
  run_number: id,
  status,
  updated_at: "2026-12-09T00:01:00Z",
  workflow_id: 1,
});

const runsBody = (runs: readonly ReturnType<typeof run>[]): string =>
  JSON.stringify({ total_count: runs.length, workflow_runs: runs });

const nextLink = (port: number, page: number): string =>
  `<http://127.0.0.1:${port}/repos/o/r/actions/runs?page=${page}>; rel="next"`;

it.live("a workflow run listing decodes and sends its filters", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: runsBody([run(1)]), status: 200 });
    const result = yield* listWorkflowRuns({
      branch: "main",
      event: "push",
      repository: "o/r",
      workflow: "ci.yaml",
    }).pipe(Effect.provide(session(api.port)));
    assert.deepEqual(result.items[0]?.head_sha, "a".repeat(40));
    assert.deepEqual(result.items[0]?.conclusion, "success");
    const [request] = api.requests;
    assert.ok(request);
    const url = new URL(request.url, "http://fake");
    assert.deepEqual(url.pathname, "/repos/o/r/actions/workflows/ci.yaml/runs");
    assert.deepEqual(url.searchParams.get("branch"), "main");
    assert.deepEqual(url.searchParams.get("event"), "push");
    assert.deepEqual(url.searchParams.get("per_page"), "100");
    yield* api.close;
  })
);

it.live("a running workflow carries no conclusion", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: runsBody([run(2, "in_progress", null)]),
      status: 200,
    });
    const result = yield* listWorkflowRuns({ repository: "o/r" }).pipe(
      Effect.provide(session(api.port))
    );
    assert.isNull(result.items[0]?.conclusion);
    assert.deepEqual(result.items[0]?.status, "in_progress");
    yield* api.close;
  })
);

it.live("the runs listing follows Link next and aggregates the pages", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: runsBody([run(1)]),
        headers: { link: nextLink(api.port, 2) },
        status: 200,
      },
      { body: runsBody([run(2)]), status: 200 }
    );
    const result = yield* listWorkflowRuns({ repository: "o/r" }).pipe(
      Effect.provide(session(api.port))
    );
    assert.deepEqual(
      result.items.map((entry) => entry.id),
      [1, 2]
    );
    assert.deepEqual(result.pages, 2);
    yield* api.close;
  })
);

it.live("an unknown run status is a decode failure", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: runsBody([run(1, "skipped", null)]),
      status: 200,
    });
    const error = yield* firstError(
      listWorkflowRuns({ repository: "o/r" }).pipe(
        Effect.provide(session(api.port))
      )
    );
    assert.deepEqual(error.kind, "decode");
    yield* api.close;
  })
);

it.live("a missing workflow run surfaces as its HTTP kind", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: '{"message":"Not Found"}', status: 404 });
    const error = yield* firstError(
      getWorkflowRun({ repository: "o/r", runId: 9 }).pipe(
        Effect.provide(session(api.port))
      )
    );
    assert.deepEqual(error.kind, "http");
    assert.deepEqual(error.status, 404);
    yield* api.close;
  })
);

it.live("a malformed repository is refused before the wire", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    const error = yield* firstError(
      listWorkflowRuns({ repository: "not a slug" }).pipe(
        Effect.provide(session(api.port))
      )
    );
    assert.deepEqual(error.kind, "config");
    assert.deepEqual(api.requests.length, 0);
    yield* api.close;
  })
);

it.live("the client's fake layer answers the endpoint shapes", () =>
  Effect.gen(function* () {
    const result = yield* listWorkflowRuns({ repository: "o/r" }).pipe(
      Effect.provide(
        GitHubFake(() =>
          Effect.succeed({
            body: { total_count: 1, workflow_runs: [run(5)] },
            status: 200,
          })
        )
      )
    );
    assert.deepEqual(result.items[0]?.id, 5);
    assert.deepEqual(result.pages, 1);
  })
);
