import { it } from "@effect/vitest";
import { Process } from "@homelab/process";
import type { CommandResult, CommandSpec } from "@homelab/process/command";
import { Effect, Layer, Runtime } from "effect";
import { expect } from "vitest";

import type { SweepConfig } from "../sweeper.ts";
import { sweep } from "../sweeper.ts";

const repo = "gwkline/launchpad";
const root = `repos/${repo}`;
const config: SweepConfig = {
  repos: [repo],
  dryRun: false,
  now: Date.parse("2026-09-17T12:00:00Z") / 1000,
  pingAfterHours: 168,
  pingReviewer: "gwkline",
  redGraceHours: 24,
  medicMax: 4,
  driftCommits: 50,
  skipAuth: true,
  retryAttempts: 5,
  retryDelayMs: 0,
  timeoutMs: 60_000,
  labels: { queued: "factory/queued", stuck: "factory/stuck" },
};

const pull = (
  number: number,
  issue = number,
  ref = `factory/issue-${issue}/code-pr`
) => ({
  number,
  draft: false,
  created_at: "2026-08-20T00:00:00Z",
  head: { ref, sha: `head${number}` },
  base: { ref: "main", sha: `base${number}` },
});
const green = { conclusion: "success" };
const red = (completed_at: string) => ({
  name: "lint",
  conclusion: "failure",
  completed_at,
});
const stale = red("2026-09-14T00:00:00Z");
const timedOut = {
  name: "build",
  conclusion: "timed_out",
  completed_at: "2026-09-14T01:00:00Z",
};
const failureMarker = (sha: string) => `<!-- factory:medic:${sha}:failed -->`;
const answer = (json: unknown, exitCode = 0): CommandResult => ({
  command: "gh",
  stdout: JSON.stringify(json),
  stderr: "",
  exitCode,
});
const targetNumber = (endpoint: string) =>
  Number(/\/(?:issues|pulls)\/(?<number>\d+)/u.exec(endpoint)?.groups?.number);
const field = (args: readonly string[], key: string) =>
  args.find((item) => item.startsWith(`${key}=`))?.slice(key.length + 1) ?? "";
const checkHead = (endpoint: string) =>
  /\/commits\/(?<sha>[^/]+)\/check-runs$/u.exec(endpoint)?.groups?.sha;
const comparisonBase = (endpoint: string) =>
  /\/compare\/(?<base>[^/]+)\.\.\.main$/u.exec(endpoint)?.groups?.base;

const fixture = () => {
  const prs = [pull(21, 20), pull(22), pull(23, 30)];
  const checks = new Map([
    ["head21", [green]],
    ["head22", [stale, red("2026-09-17T08:00:00Z")]],
    ["head23", [stale, timedOut]],
  ]);
  const comments = new Map<number, { id: number; body: string }[]>([
    [
      23,
      [
        ...Array.from({ length: 4 }, () => failureMarker("head23")),
        failureMarker("olddigest"),
      ].map((body, index) => ({ body, id: index + 1 })),
    ],
  ]);
  const comparisons = new Map([
    ["base21", 60],
    ["base22", 3],
    ["base23", 75],
  ]);
  const reviews = new Map<number, { state: string }[]>();
  const requested = new Map<number, { login: string }[]>();
  const issueLabels = new Map<number, { name: string }[]>([
    [30, [{ name: "factory/draft-pr" }]],
  ]);
  const issues: {
    number: number;
    title: string;
    body: string;
    label: string;
  }[] = [];
  const writes: string[][] = [];
  const failedReads = new Set<string>();
  const failedWrites = new Map<string, number>();
  let commentId = 1000;
  let loseFiledComment = false;
  let authFailures = 0;
  let authCalls = 0;
  const read = (endpoint: string, args: readonly string[]) => {
    const number = targetNumber(endpoint);
    if (failedReads.has(endpoint)) {
      return answer({}, 1);
    }
    if (endpoint === `${root}/pulls?state=open&per_page=100`) {
      expect(args.slice(0, 2)).toEqual(["--paginate", "--slurp"]);
      return answer([prs.slice(0, 2), prs.slice(2)]);
    }
    if (endpoint === "search/issues") {
      const marker =
        /"(?<marker>[^"]+)"/u.exec(field(args, "q"))?.groups?.marker ?? "";
      return answer({
        total_count: issues.filter(({ body }) => body.includes(marker)).length,
      });
    }
    const sha = checkHead(endpoint);
    if (sha !== undefined) {
      return answer({ check_runs: checks.get(sha) ?? [] });
    }
    const base = comparisonBase(endpoint);
    if (base !== undefined) {
      return answer({ ahead_by: comparisons.get(base) ?? 0 });
    }
    if (endpoint === `${root}/issues/${number}/comments?per_page=100`) {
      return answer(comments.get(number) ?? []);
    }
    if (endpoint === `${root}/issues/${number}`) {
      return answer({ labels: issueLabels.get(number) ?? [] });
    }
    if (endpoint === `${root}/pulls/${number}/reviews`) {
      return answer(reviews.get(number) ?? []);
    }
    if (endpoint === `${root}/pulls/${number}/requested_reviewers`) {
      return answer({ users: requested.get(number) ?? [] });
    }
    throw new Error(`Unexpected GitHub read: ${endpoint}`);
  };
  const write = (method: string, endpoint: string, args: readonly string[]) => {
    const number = targetNumber(endpoint);
    writes.push([method, endpoint]);
    const exitCode = failedWrites.get(endpoint);
    if (exitCode !== undefined) {
      return answer({}, exitCode);
    }
    if (method === "POST" && endpoint === `${root}/issues/${number}/comments`) {
      const body = field(args, "body");
      expect(body).toMatch(/^<!-- factory:sweep:(?:filed|drift):\d+ -->/u);
      if (loseFiledComment && body.includes("factory:sweep:filed:")) {
        return answer({}, 1);
      }
      const comment = { id: commentId, body };
      commentId += 1;
      comments.set(number, [...(comments.get(number) ?? []), comment]);
      return answer(comment);
    }
    if (method === "PATCH" && endpoint.startsWith(`${root}/issues/comments/`)) {
      const id = Number(endpoint.split("/").at(-1));
      const comment = [...comments.values()]
        .flat()
        .find((candidate) => candidate.id === id);
      if (!comment) {
        throw new Error("PATCH must target an existing comment");
      }
      expect(comment.body).toContain("factory:sweep:drift:");
      comment.body = field(args, "body");
      return answer(comment);
    }
    if (
      method === "POST" &&
      endpoint === `${root}/pulls/${number}/requested_reviewers`
    ) {
      const users = [{ login: field(args, "reviewers[]") }];
      requested.set(number, users);
      return answer({ users });
    }
    if (method === "POST" && endpoint === `${root}/labels`) {
      expect(field(args, "name")).toBe("factory/queued");
      return answer({});
    }
    if (method === "POST" && endpoint === `${root}/issues`) {
      const issue = {
        number: 500 + issues.length,
        title: field(args, "title"),
        body: field(args, "body"),
        label: field(args, "labels[]"),
      };
      issues.push(issue);
      return answer(issue);
    }
    throw new Error(
      `Unexpected or forbidden GitHub write: ${method} ${endpoint}`
    );
  };
  const run = ({ command, args }: CommandSpec): CommandResult => {
    expect(command).toBe("gh");
    const [sub, ...rest] = args;
    if (sub === "auth") {
      expect(rest).toEqual(["status"]);
      authCalls += 1;
      return answer({}, authCalls <= authFailures ? 1 : 0);
    }
    expect(sub).toBe("api");
    const method = rest[0] === "-X" ? (rest[1] ?? "") : "GET";
    const route =
      rest[0] === "-X" || rest[0] === "--paginate" ? rest[2] : rest[0];
    return method === "GET"
      ? read(route ?? "", rest)
      : write(method, route ?? "", rest);
  };
  const layer = Layer.succeed(Process, {
    run: (spec) => Effect.sync(() => run(spec)),
  });
  return {
    prs,
    checks,
    comments,
    comparisons,
    reviews,
    requested,
    issueLabels,
    issues,
    writes,
    failedReads,
    failedWrites,
    loseMarker: () => {
      loseFiledComment = true;
    },
    failAuth: (times: number) => {
      authFailures = times;
    },
    authCalls: () => authCalls,
    tick: (overrides: Partial<SweepConfig> = {}) =>
      sweep({ ...config, ...overrides }).pipe(Effect.provide(layer)),
  };
};

it.effect(
  "pings old green, leaves fresh red to medic, and files once for exhausted red",
  Effect.fnUntraced(function* tickTwice() {
    const gh = fixture();
    yield* gh.tick();
    expect(gh.writes).toEqual([
      ["POST", `${root}/issues/21/comments`],
      ["POST", `${root}/pulls/21/requested_reviewers`],
      ["POST", `${root}/issues/23/comments`],
      ["POST", `${root}/labels`],
      ["POST", `${root}/issues`],
      ["POST", `${root}/issues/23/comments`],
    ]);
    expect(gh.requested.get(21)).toEqual([{ login: "gwkline" }]);
    expect(gh.issues).toEqual([
      {
        number: 500,
        title: "[factory] repair stalled PR #23 (ci-red)",
        label: "factory/queued",
        body: expect.stringContaining("<!-- factory:sweep:filed:23 -->"),
      },
    ]);
    expect(gh.issues[0]?.body).toContain("medic retries exhausted (4/4)");
    expect(gh.issues[0]?.body).toContain("75 commits");
    expect(gh.issues[0]?.body).toContain("- lint: failure\n- build: timed_out");
    expect(gh.comments.get(23)?.map(({ body }) => body)).toContainEqual(
      expect.stringContaining("<!-- factory:sweep:filed:23 -->")
    );
    yield* gh.tick();
    expect(gh.writes.slice(6)).toEqual([
      ["PATCH", `${root}/issues/comments/1000`],
      ["PATCH", `${root}/issues/comments/1001`],
    ]);
    expect(gh.issues).toHaveLength(1);
  })
);

it.effect(
  "a failed drift warning stops the tick with the GitHub CLI exit code",
  Effect.fnUntraced(function* driftRefusal() {
    const gh = fixture();
    const endpoint = `${root}/issues/21/comments`;
    gh.failedWrites.set(endpoint, 4);
    const error = yield* Effect.flip(gh.tick());
    expect(Runtime.getErrorExitCode(error)).toBe(4);
    expect(gh.writes).toEqual([["POST", endpoint]]);
  })
);

it.effect(
  "search prevents a duplicate when the PR marker write failed",
  Effect.fnUntraced(function* markerFallback() {
    const gh = fixture();
    gh.loseMarker();
    yield* gh.tick();
    yield* gh.tick();
    expect(gh.issues).toHaveLength(1);
    expect(
      gh.comments
        .get(23)
        ?.some(({ body }) => body.includes("factory:sweep:filed:23"))
    ).toBe(false);
  })
);

it.effect(
  "stuck can override retries, but stale markers from another head do not exhaust the current head",
  Effect.fnUntraced(function* checkMedicBudget() {
    const gh = fixture();
    gh.comments.set(
      23,
      [
        failureMarker("head23"),
        ...Array.from({ length: 4 }, () => failureMarker("old")),
      ].map((body, index) => ({ body, id: index + 1 }))
    );
    yield* gh.tick();
    expect(gh.issues).toHaveLength(0);
    gh.issueLabels.set(30, [{ name: "factory/stuck" }]);
    yield* gh.tick();
    expect(gh.issues[0]?.body).toContain("linked issue #30 is factory/stuck");
  })
);

it.effect(
  "dry run never writes, and required reads and the human review gate prevent inappropriate writes",
  Effect.fnUntraced(function* avoidWrites() {
    const gh = fixture();
    yield* gh.tick({ dryRun: true });
    expect(gh.writes).toEqual([]);
    gh.comparisons.clear();
    gh.reviews.set(21, [{ state: "CHANGES_REQUESTED" }]);
    gh.failedReads.add(`${root}/issues/30`);
    gh.prs.push(
      { ...pull(24), draft: true },
      pull(25, 25, "feature/unrelated"),
      pull(26),
      pull(27),
      pull(28)
    );
    gh.checks.set("head24", [stale]);
    gh.checks.set("head25", [stale]);
    gh.checks.set("head26", [{ ...green, conclusion: "" }]);
    gh.checks.set("head27", [stale]);
    gh.checks.set("head28", [stale]);
    gh.failedReads.add(`${root}/issues/27/comments?per_page=100`);
    gh.failedReads.add(`${root}/commits/head28/check-runs`);
    yield* gh.tick();
    expect(gh.writes).toEqual([]);
  })
);

it.effect(
  "auth is retried only up to the configured attempt limit",
  Effect.fnUntraced(function* retryAuth() {
    const gh = fixture();
    gh.failAuth(1);
    yield* gh.tick({ skipAuth: false, dryRun: true });
    expect(gh.authCalls()).toBe(2);
    gh.failAuth(9);
    const error = yield* Effect.flip(
      gh.tick({ skipAuth: false, retryAttempts: 2 })
    );
    expect(error).toMatchObject({ _tag: "AuthFailed" });
    expect(gh.authCalls()).toBe(4);
    expect(gh.writes).toEqual([]);
  })
);
