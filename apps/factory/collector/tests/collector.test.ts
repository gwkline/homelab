// Tick behavior against a fake GitHub client (no HTTP).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import {
  configFromEnv,
  FACTORY_LIFECYCLE_LABELS,
  runIdempotencyKey,
} from "../config.ts";
import type { CollectorConfig } from "../config.ts";
import type { CollectorClient, IssueRef } from "../github-client.ts";
import { githubError } from "../github-errors.ts";
import {
  collectTick as tick,
  createTokenProvider,
  runCollector,
} from "../run-collector.ts";

const loadConfig = (env: NodeJS.ProcessEnv) =>
  Effect.runSync(configFromEnv(env));
const collectTick = (config: CollectorConfig, client: CollectorClient) =>
  Effect.runPromise(tick(config, client));

const issueRef = (number: number, extra: Partial<IssueRef> = {}): IssueRef => ({
  authorAssociation: "OWNER",
  isPullRequest: false,
  labels: [],
  number,
  state: "open",
  title: `Issue ${number} — <script>alert("untrusted")</script>`,
  updatedAt: "2026-09-01T00:00:00Z",
  ...extra,
});

interface Call {
  kind: "list" | "get" | "add";
  repo?: string;
  labels?: string[];
  number?: number;
}

// Records every call; the issue map may be mutated between calls to simulate
// races.
const fakeClient = (
  repos: Map<string, IssueRef[]>,
  overrides: Partial<CollectorClient> = {}
): { calls: Call[]; client: CollectorClient } => {
  const calls: Call[] = [];
  const client: CollectorClient = {
    addLabels: (repo, issueNumber, labels) =>
      Effect.sync(() => {
        calls.push({ kind: "add", labels, number: issueNumber, repo });
      }),
    getIssue: (repo, issueNumber) =>
      Effect.sync(
        () => repos.get(repo)?.find((i) => i.number === issueNumber) ?? null
      ),
    listOpenIssues: (repo) =>
      Effect.sync(() => {
        calls.push({ kind: "list", repo });
        return {
          etag: '"e1"',
          issues: [...(repos.get(repo) ?? [])],
          notModified: false,
          pages: 1,
        };
      }),
    ...overrides,
  };
  return { calls, client };
};

const baseEnv = {
  FACTORY_REPOS: "o/r",
  GITHUB_API_BASE: "https://github.example/api/v3",
};

test("eligible open issue is queued exactly once with a deterministic idempotency key", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { calls, client } = fakeClient(repos);
  const config = loadConfig(baseEnv);
  const result = await collectTick(config, client);
  assert.equal(result.queued, 1);
  assert.deepEqual(calls.at(-1), {
    kind: "add",
    labels: ["factory/queued"],
    number: 1,
    repo: "o/r",
  });
  const key = runIdempotencyKey("o/r", 1, "code-pr", "v1");
  assert.equal(key, runIdempotencyKey("o/r", 1, "code-pr", "v1"));
  assert.match(key, /^[0-9a-f]{64}$/u);
});

test("repeated polls never duplicate the Run (label is the ledger)", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const config = loadConfig(baseEnv);

  const first = fakeClient(repos);
  const firstResult = await collectTick(config, first.client);
  assert.equal(firstResult.queued, 1);

  // The first tick's label write is now visible on the issue.
  repos.set("o/r", [issueRef(1, { labels: ["factory/queued"] })]);
  const second = fakeClient(repos);
  const secondResult = await collectTick(config, second.client);
  assert.equal(secondResult.queued, 0);
  assert.equal(secondResult.skipped["already-run"], 1);
  assert.ok(!second.calls.some((c) => c.kind === "add"));
});

test("same-tick duplicate listings map to one Run", async () => {
  const repos = new Map([
    ["o/r", [issueRef(1), issueRef(1, { updatedAt: "2026-09-02T00:00:00Z" })]],
  ]);
  const { calls, client } = fakeClient(repos);
  const result = await collectTick(loadConfig(baseEnv), client);
  const adds = calls.filter((c) => c.kind === "add");
  assert.equal(adds.length, 1);
  assert.equal(result.skipped.duplicate, 1);
});

test("closed issues, pull requests, and terminal labels are skipped", async () => {
  const repos = new Map([
    [
      "o/r",
      [
        issueRef(1, { state: "closed" }),
        issueRef(2, { isPullRequest: true }),
        issueRef(3, { labels: ["factory/failed"] }),
        issueRef(4, { labels: ["factory/in-progress"] }),
        issueRef(5, { labels: ["factory/draft-pr"] }),
        issueRef(6),
      ],
    ],
  ]);
  const { calls, client } = fakeClient(repos);
  const result = await collectTick(loadConfig(baseEnv), client);
  const added = calls.filter((c) => c.kind === "add").map((c) => c.number);
  assert.deepEqual(added, [6]);
  assert.equal(result.skipped.closed, 1);
  assert.equal(result.skipped["pull-request"], 1);
  assert.equal(result.skipped["already-run"], 3);
});

test("lifecycle labels are the factory-wide list in apps/factory/lib/labels.json", () => {
  const shared = JSON.parse(
    readFileSync(new URL("../../lib/labels.json", import.meta.url), "utf-8")
  ) as Record<string, string>;
  assert.deepEqual(
    FACTORY_LIFECYCLE_LABELS.toSorted(),
    Object.values(shared).toSorted()
  );
  assert.ok(FACTORY_LIFECYCLE_LABELS.includes("factory/stuck"));
});

test("eligibility label gates admission when configured", async () => {
  const repos = new Map([
    ["o/r", [issueRef(1, { labels: ["run-agent"] }), issueRef(2)]],
  ]);
  const { calls, client } = fakeClient(repos);
  const config = loadConfig({
    ...baseEnv,
    FACTORY_ELIGIBILITY_LABEL: "run-agent",
  });
  const result = await collectTick(config, client);
  const added = calls.filter((c) => c.kind === "add").map((c) => c.number);
  assert.deepEqual(added, [1]);
  assert.equal(result.skipped["not-eligible-label"], 1);
});

test("a labelled issue whose author is not a collaborator is skipped", async () => {
  const repos = new Map([
    [
      "o/r",
      [
        issueRef(1, { labels: ["factory"] }),
        issueRef(2, { authorAssociation: "MEMBER", labels: ["factory"] }),
        issueRef(3, { authorAssociation: "COLLABORATOR", labels: ["factory"] }),
        issueRef(4, { authorAssociation: "NONE", labels: ["factory"] }),
        issueRef(5, { authorAssociation: "CONTRIBUTOR", labels: ["factory"] }),
        issueRef(6, {
          authorAssociation: "FIRST_TIME_CONTRIBUTOR",
          labels: ["factory"],
        }),
      ],
    ],
  ]);
  const { calls, client } = fakeClient(repos);
  const config = loadConfig({
    ...baseEnv,
    FACTORY_ELIGIBILITY_LABEL: "factory",
  });
  const result = await collectTick(config, client);
  const added = calls.filter((c) => c.kind === "add").map((c) => c.number);
  assert.deepEqual(added, [1, 2, 3]);
  assert.equal(result.skipped["not-collaborator"], 3);
});

test("race narrowing: issue closed between list and write is skipped", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { calls, client } = fakeClient(repos, {
    getIssue: () => Effect.succeed(issueRef(1, { state: "closed" })),
  });
  const result = await collectTick(loadConfig(baseEnv), client);
  assert.equal(result.queued, 0);
  assert.equal(result.skipped.closed, 1);
  assert.ok(!calls.some((c) => c.kind === "add"));
});

test("race narrowing: issue claimed between list and write is skipped", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { calls, client } = fakeClient(repos, {
    getIssue: () =>
      Effect.succeed(issueRef(1, { labels: ["factory/in-progress"] })),
  });
  const result = await collectTick(loadConfig(baseEnv), client);
  assert.equal(result.queued, 0);
  assert.equal(result.skipped["already-run"], 1);
  assert.ok(!calls.some((c) => c.kind === "add"));
});

test("dry run writes nothing but reports what it would queue", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { calls, client } = fakeClient(repos);
  const config = loadConfig({ ...baseEnv, FACTORY_COLLECTOR_DRY_RUN: "true" });
  const result = await collectTick(config, client);
  assert.equal(result.queued, 0);
  assert.equal(result.wouldQueue, 1);
  assert.ok(!calls.some((c) => c.kind === "add"));
});

test("untrusted titles are never executed or interpolated — only logged", async () => {
  const hostile = 'x" && rm -rf / && echo "pwned\n${{ github }}';
  const repos = new Map([["o/r", [issueRef(1, { title: hostile })]]]);
  const { client } = fakeClient(repos);
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]): void => {
    logs.push(args.join(" "));
  };
  try {
    await collectTick(loadConfig(baseEnv), client);
  } finally {
    console.log = original;
  }
  const queuedLine = logs.find((line) => line.includes("Run created"));
  assert.ok(queuedLine);
  assert.match(queuedLine, /title=/u);
});

test("pagination cap keeps the cursor conservative", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { client } = fakeClient(repos, {
    listOpenIssues: () =>
      Effect.succeed({
        etag: '"e1"',
        issues: [issueRef(1)],
        notModified: false,
        pages: 10,
      }),
  });
  const config = loadConfig(baseEnv);
  const result = await collectTick(config, client);
  assert.equal(result.queued, 1);
  assert.equal(result.nextSince, null);
});

test("cursor advances to the newest update when every repo completed", async () => {
  const repos = new Map([
    ["o/a", [issueRef(1, { updatedAt: "2026-09-02T12:00:00Z" })]],
    ["o/b", [issueRef(2, { updatedAt: "2026-09-03T08:30:00Z" })]],
  ]);
  const { client } = fakeClient(repos);
  const config = loadConfig({ ...baseEnv, FACTORY_REPOS: "o/a,o/b" });
  const result = await collectTick(config, client);
  assert.equal(result.nextSince, "2026-09-03T08:30:00Z");
});

test("repo failure isolates other repos and keeps the cursor", async () => {
  const repos = new Map([["o/b", [issueRef(2)]]]);
  const { calls, client } = fakeClient(repos, {
    listOpenIssues: (repo) =>
      Effect.gen(function* listOpenIssues() {
        if (repo === "o/a") {
          return yield* githubError(
            "server",
            "GitHub API server error (HTTP 503)",
            503
          );
        }
        calls.push({ kind: "list", repo });
        return {
          etag: null,
          issues: [...(repos.get(repo) ?? [])],
          notModified: false,
          pages: 1,
        };
      }),
  });
  const config = loadConfig({ ...baseEnv, FACTORY_REPOS: "o/a,o/b" });
  const result = await collectTick(config, client);
  assert.equal(result.queued, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0] ?? "", /o\/a/u);
  assert.equal(result.nextSince, null);
});

test("404 on recheck counts as not-found, not an error", async () => {
  const repos = new Map([["o/r", [issueRef(1)]]]);
  const { calls, client } = fakeClient(repos, {
    getIssue: () => Effect.fail(githubError("http", "Not Found", 404)),
  });
  const result = await collectTick(loadConfig(baseEnv), client);
  assert.equal(result.queued, 0);
  assert.equal(result.skipped["not-found"], 1);
  assert.equal(result.errors.length, 0);
  assert.ok(!calls.some((c) => c.kind === "add"));
});

test("token provider prefers the App and falls back to GH_TOKEN", async () => {
  const app = await Effect.runPromise(
    createTokenProvider({
      GITHUB_APP_ID: "123",
      GITHUB_APP_INSTALLATION_ID: "456",
      GITHUB_APP_PRIVATE_KEY:
        "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      GITHUB_API_BASE: "https://github.example/api/v3",
    })
  );
  assert.equal(app.mode, "app");

  const pat = await Effect.runPromise(
    createTokenProvider({ GH_TOKEN: "ghs_test" })
  );
  assert.equal(pat.mode, "pat");
  assert.equal(await Effect.runPromise(pat.token), "ghs_test");

  await assert.rejects(
    Effect.runPromise(createTokenProvider({})),
    (error: unknown) =>
      error instanceof Error &&
      /no GitHub access configured/u.test(error.message)
  );
});

test("a 304 keeps the cursor without rechecking or writing", async () => {
  const { calls, client } = fakeClient(new Map(), {
    listOpenIssues: () =>
      Effect.succeed({ etag: '"e1"', issues: [], notModified: true, pages: 0 }),
  });
  const since = "2026-09-01T00:00:00.000Z";
  const result = await collectTick(
    loadConfig({ ...baseEnv, FACTORY_SINCE: since }),
    client
  );
  assert.equal(result.nextSince, since);
  assert.equal(result.reposOk, 1);
  assert.equal(result.seen, 0);
  assert.deepEqual(calls, []);
});

test("recheck and write failures do not prevent later issues from queuing", async () => {
  const { client } = fakeClient(
    new Map([["o/r", [issueRef(1), issueRef(2), issueRef(3)]]]),
    {
      getIssue: (_, number) =>
        number === 1
          ? Effect.fail(githubError("server", "cannot recheck", 503))
          : Effect.succeed(issueRef(number)),
      addLabels: (_, number) =>
        number === 2
          ? Effect.fail(githubError("http", "cannot add label", 403))
          : Effect.void,
    }
  );
  const result = await collectTick(loadConfig(baseEnv), client);
  assert.equal(result.queued, 1);
  assert.equal(result.nextSince, null);
  assert.deepEqual(result.errors, [
    "o/r: recheck failed for #1 (cannot recheck)",
    "o/r: queue failed for #2 (cannot add label)",
  ]);
});

const runWithResponse = (env: NodeJS.ProcessEnv, response: Response) =>
  Effect.runPromise(
    runCollector(env).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, () =>
        Promise.resolve(response)
      )
    )
  );

test("collector returns config, empty success, and failed-tick exit codes", async () => {
  assert.equal(await runWithResponse({}, new Response("[]")), 78);
  assert.equal(await runWithResponse(baseEnv, new Response("[]")), 78);
  const env = { ...baseEnv, GH_TOKEN: "test-token" };
  assert.equal(await runWithResponse(env, new Response("[]")), 0);
  assert.equal(
    await runWithResponse(env, new Response(null, { status: 403 })),
    1
  );
});

test("empty repo configuration names FACTORY_REPOS in the diagnostic", () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, FACTORY_REPOS: "" }),
    (error: unknown) =>
      error instanceof Error && /FACTORY_REPOS is required/u.test(error.message)
  );
});
