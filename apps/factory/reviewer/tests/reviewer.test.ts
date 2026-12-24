import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Console, Effect, Layer } from "effect";

import { runReviewer } from "../reviewer.ts";

const repo = "gwkline/homelab";
const launchpad = "gwkline/launchpad";
const auto = { FACTORY_REVIEWER_AUTO_MERGE: "true" };
const success = {
  check_runs: [{ conclusion: "success", status: "completed" }],
};
const approved = [{ state: "APPROVED" }];
const changed = [{ state: "CHANGES_REQUESTED" }];
const docs = [[{ filename: "docs/notes.md" }]];
const pr = (
  number: number,
  draft = false,
  ref = `factory/issue-${number + 10}/code-pr`,
  labels: string[] = []
) => ({
  draft,
  head: { ref, sha: `sha-${number}` },
  labels: labels.map((name) => ({ name })),
  number,
});

const answer = (body: unknown, exitCode = 0) => ({
  command: "gh" as const,
  exitCode,
  stderr: "",
  stdout: JSON.stringify(body),
});
const failed = answer(null, 1);

const inspectPR = (
  checks: unknown = success,
  reviews: unknown = [],
  twice: unknown = reviews
) => [answer(checks), answer(reviews), answer(twice)];

const run = Effect.fnUntraced(function* run(
  results: ReturnType<typeof answer>[],
  env: NodeJS.ProcessEnv = {}
) {
  const script = makeProcessScript();
  script.results.push(...results);
  const messages: string[] = [];
  const capture: Console.Console = {
    ...console,
    log: (...args: readonly unknown[]) => {
      messages.push(args.join(" "));
    },
  };
  const code = yield* runReviewer({
    FACTORY_REPO: repo,
    FACTORY_RETRY_DELAY: "0",
    GH_AUTH_SKIP: "1",
    ...env,
  }).pipe(
    Effect.provide(Layer.merge(makeProcessFake(script), NodeServices.layer)),
    Effect.provideService(Console.Console, capture)
  );
  expect(script.results).toEqual([]);
  expect(script.calls.every((call) => call.command === "gh")).toBe(true);
  return {
    calls: script.calls.map(({ args }) => args),
    code,
    log: messages.join("\n"),
  };
});

const writes = (calls: readonly (readonly string[])[]) =>
  calls.filter((args) => args[0] === "pr" || args[1] === "-X");

it.effect(
  "votes on both factory drafts and approved PRs, ignores non-factory branches and edits the first matching comment in place",
  Effect.fnUntraced(function* reviewStates() {
    const result = yield* run(
      [
        answer([
          [pr(8, true)],
          [
            pr(10, false, undefined, ["factory/needs-review"]),
            pr(11, false, "feature/unrelated"),
          ],
        ]),
        ...inspectPR(success, approved),
        answer([[]]),
        answer({}),
        ...inspectPR(success, approved),
        answer([
          [{ body: "<!-- factory:review:8 -->", id: 30 }],
          [
            { body: "<!-- factory:review:10 -->", id: 101 },
            { body: "<!-- factory:review:10 -->", id: 102 },
          ],
        ]),
        answer({}),
      ],
      { FACTORY_REPO: launchpad }
    );
    expect(result.code).toBe(0);
    expect(result.log).toMatch(/#8.*ready-for-review/u);
    expect(result.log).toMatch(/#10.*APPROVED/u);
    expect(result.log).not.toContain("PR #11");
    expect(result.log).toContain("[reviewer] done");
    expect(writes(result.calls)).toEqual([
      [
        "api",
        "-X",
        "POST",
        `repos/${launchpad}/issues/8/comments`,
        "-f",
        expect.stringContaining("body=<!-- factory:review:8 -->\n"),
      ],
      [
        "api",
        "-X",
        "PATCH",
        `repos/${launchpad}/issues/comments/101`,
        "-f",
        `body=<!-- factory:review:10 -->
## 🔍 Factory Review Status

| | |
|---|---|
| Verdict | ready-to-merge |
| Detail | APPROVED + CI green ✅ |
| CI | green (success) |
| Review decision | APPROVED |
| Linked issue | #20 |

_Updated by factory-reviewer (auto-managed comment; do not edit)._`,
      ],
    ]);
  })
);

it.effect(
  "merges only when every changed-file page is readable and has no protected current or former path",
  Effect.fnUntraced(function* mergePaths() {
    const result = yield* run(
      [
        answer([[pr(20), pr(21), pr(22), pr(23), pr(24)]]),
        ...inspectPR(),
        answer(docs),
        answer({}),
        answer({}),
        answer([]),
        answer({}),
        ...inspectPR(),
        answer([...docs, [{ filename: ".github/workflows/ci.yaml" }]]),
        answer({}),
        answer([]),
        answer({}),
        ...inspectPR(),
        failed,
        answer({}),
        answer([]),
        answer({}),
        ...inspectPR(),
        answer([
          [
            {
              filename: "docs/renamed.md",
              previous_filename: "apps/factory/reviewer/Dockerfile",
            },
          ],
        ]),
        answer({}),
        answer([]),
        answer({}),
        ...inspectPR(),
        answer([[{ path: "not a filename" }]]),
        answer({}),
        answer([]),
        answer({}),
      ],
      auto
    );
    expect(result.code).toBe(0);
    expect(writes(result.calls).filter((args) => args[0] === "pr")).toEqual([
      ["pr", "merge", "20", "-R", repo, "--squash", "--delete-branch"],
    ]);
    expect(result.calls).toContainEqual([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/21/files?per_page=100`,
    ]);
    expect(result.log).toContain(
      "PR #21: changes merge-gate paths (.github/workflows/ci.yaml) — not merging"
    );
    expect(result.log).toContain(
      "PR #22: cannot list its changed files — not merging"
    );
    expect(result.log).toContain(
      "PR #23: changes merge-gate paths (apps/factory/reviewer/Dockerfile) — not merging"
    );
    expect(result.log).toContain(
      "PR #24: cannot list its changed files — not merging"
    );
  })
);

it.effect(
  "blocks auto-merge for each reviewer dependency but permits unrelated workspace manifests",
  Effect.fnUntraced(function* reviewerDependencies() {
    const protectedPaths = [
      "packages/domain/src/factory-helpers.ts",
      "packages/process/src/process.ts",
      "package-lock.json",
      "package.json",
      "apps/hermes/package.json",
    ];
    const result = yield* run(
      [
        answer([[...protectedPaths.map((_, index) => pr(70 + index)), pr(75)]]),
        ...protectedPaths.flatMap((filename) => [
          ...inspectPR(),
          answer([[{ filename }]]),
          answer({}),
          answer([]),
          answer({}),
        ]),
        ...inspectPR(),
        answer([[{ filename: "packages/api/package.json" }]]),
        answer({}),
        answer({}),
        answer([]),
        answer({}),
      ],
      auto
    );
    expect(result.code).toBe(0);
    expect(writes(result.calls).filter((args) => args[0] === "pr")).toEqual([
      ["pr", "merge", "75", "-R", repo, "--squash", "--delete-branch"],
    ]);
    for (const [index, path] of protectedPaths.entries()) {
      expect(result.log).toContain(
        `PR #${70 + index}: changes merge-gate paths (${path}) — not merging`
      );
    }
  })
);

it.effect(
  "only green drafts flip ready; red, unknown, and unreadable checks cannot trigger a merge or label",
  Effect.fnUntraced(function* checkGate() {
    const pending = { check_runs: [{ conclusion: null, status: "queued" }] };
    const red = {
      check_runs: [{ conclusion: "failure", status: "completed" }],
    };
    const unknown = {
      check_runs: [{ conclusion: "neutral", status: "completed" }],
    };
    const result = yield* run(
      [
        answer([[pr(30, true), pr(31), pr(32), pr(33), pr(34), pr(35, true)]]),
        ...inspectPR(),
        failed,
        answer([]),
        answer({}),
        ...inspectPR(red),
        answer([]),
        answer({}),
        ...inspectPR(unknown),
        answer([]),
        answer({}),
        failed,
        answer([]),
        answer([]),
        answer([]),
        answer({}),
        ...inspectPR(pending),
        answer([]),
        answer({}),
        ...inspectPR(pending),
        answer([]),
        answer({}),
      ],
      auto
    );
    expect(result.code).toBe(0);
    expect(
      writes(result.calls).filter(
        (args) => args[0] === "pr" || args[3]?.endsWith("/labels")
      )
    ).toEqual([["pr", "ready", "30", "-R", repo]]);
    expect(result.log).toContain("could not flip ready");
    expect(result.log).toMatch(/#31.*ci-red/u);
    expect(result.log).toMatch(/#32.*ci=unknown/u);
    expect(result.log).toMatch(/#33.*ci-pending/u);
    expect(result.log).toMatch(/#34.*ci-pending/u);
  })
);

it.effect(
  "keeps the existing CI-only auto gate and label exclusions; a GitHub merge refusal does not abort",
  Effect.fnUntraced(function* reviewDecisions() {
    const result = yield* run(
      [
        answer([[pr(40), pr(41, false, undefined, ["factory/needs-review"])]]),
        ...inspectPR(success, approved, changed),
        answer(docs),
        failed,
        answer([]),
        answer({}),
        ...inspectPR(success, approved),
        answer(docs),
        answer({}),
        answer([]),
        answer({}),
      ],
      auto
    );
    expect(result.code).toBe(0);
    expect(
      writes(result.calls).filter(
        (args) => args[0] === "pr" || args[3]?.endsWith("/labels")
      )
    ).toEqual([
      ["pr", "merge", "40", "-R", repo, "--squash", "--delete-branch"],
      ["pr", "merge", "41", "-R", repo, "--squash", "--delete-branch"],
    ]);
    expect(result.log).toMatch(/#40.*review=CHANGES_REQUESTED/u);
    expect(result.log).toContain("merge refused by GitHub");
  })
);

it.effect(
  "dry-run never looks up comments or writes, even in auto mode",
  Effect.fnUntraced(function* dryRun() {
    const result = yield* run(
      [answer([[pr(50), pr(51, true)]]), ...inspectPR(), ...inspectPR()],
      {
        ...auto,
        FACTORY_REVIEWER_DRY_RUN: "true",
      }
    );
    expect(result.code).toBe(0);
    expect(result.calls.flat().some((arg) => arg.endsWith("/comments"))).toBe(
      false
    );
    expect(writes(result.calls)).toEqual([]);
  })
);

it.effect(
  "retries auth and list failures, but aborts on a comment write failure with its exit code",
  Effect.fnUntraced(function* retries() {
    const result = yield* run(
      [
        failed,
        answer(null),
        failed,
        answer([[pr(60), pr(61)]]),
        ...inspectPR(),
        failed,
        answer(null, 23),
      ],
      { FACTORY_RETRY_ATTEMPTS: "2", GH_AUTH_SKIP: "" }
    );
    expect(result.code).toBe(23);
    expect(result.calls.slice(0, 2)).toEqual([
      ["auth", "status"],
      ["auth", "status"],
    ]);
    expect(result.calls[2]).toEqual(result.calls[3]);
    expect(writes(result.calls)).toEqual([
      [
        "api",
        "-X",
        "POST",
        `repos/${repo}/issues/60/comments`,
        "-f",
        expect.stringContaining("factory:review:60"),
      ],
    ]);
    expect(result.log).not.toContain("[reviewer] done");
  })
);

it.effect.each([
  { label: "auth", log: "gh auth failed", skipAuth: "" },
  { label: "open PR listing", log: "cannot list open PRs", skipAuth: "1" },
])(
  "returns 1 when $label retries run out",
  Effect.fnUntraced(function* exhausted({
    log,
    skipAuth,
  }: {
    log: string;
    skipAuth: string;
  }) {
    const result = yield* run([failed, failed], {
      FACTORY_RETRY_ATTEMPTS: "2",
      GH_AUTH_SKIP: skipAuth,
    });
    expect(result.code).toBe(1);
    expect(result.log).toContain(log);
    expect(writes(result.calls)).toEqual([]);
  })
);
