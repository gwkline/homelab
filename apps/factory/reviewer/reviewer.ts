import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  classifyChecksJson,
  factoryProtectedPaths,
} from "@homelab/domain/factory-helpers";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import {
  Console,
  Data,
  Effect,
  FileSystem,
  Layer,
  Schedule,
  Schema,
} from "effect";
import { ChildProcess } from "effect/process";
import * as Spawner from "effect/process/ChildProcessSpawner";

const PullRequest = Schema.Struct({
  draft: Schema.Boolean,
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  labels: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String })))
  ),
  number: Schema.Int,
});
type PR = typeof PullRequest.Type;

const OpenPRs = Schema.fromJsonString(Schema.Array(Schema.Array(PullRequest)));
const Reviews = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ state: Schema.String }))
);
const CheckValue = Schema.optional(
  Schema.NullOr(Schema.Union([Schema.String, Schema.Literal(false)]))
);
const Checks = Schema.fromJsonString(
  Schema.Struct({
    check_runs: Schema.Array(
      Schema.Struct({ conclusion: CheckValue, status: CheckValue })
    ),
  })
);
const ChangedFiles = Schema.fromJsonString(
  Schema.Array(
    Schema.Array(
      Schema.Struct({
        filename: Schema.String,
        previous_filename: Schema.optional(Schema.NullOr(Schema.String)),
      })
    )
  )
);
const Comments = Schema.fromJsonString(
  Schema.Array(
    Schema.Array(
      Schema.Struct({
        body: Schema.optional(Schema.NullOr(Schema.String)),
        id: Schema.Int,
      })
    )
  )
);
const Labels = Schema.fromJsonString(
  Schema.Struct({ needs_review: Schema.String, stuck: Schema.NonEmptyString })
);

class GhFailure extends Data.TaggedError("GhFailure")<{
  readonly exitCode: number;
}> {}

const log = (message: string) => Console.log(`[reviewer] ${message}`);

const ghTimeout = (value: string) => {
  const duration = /^(?<amount>\d+(?:\.\d*)?|\.\d+)(?<unit>[smhd]?)$/u.exec(
    value
  )?.groups;
  if (!duration) {
    return Number.NaN;
  }
  const units: Readonly<Record<string, number>> = {
    d: 86_400_000,
    h: 3_600_000,
    m: 60_000,
  };
  return Number(duration.amount) * (units[duration.unit ?? ""] ?? 1000);
};

const makeGh = (runner: Process["Service"], env: NodeJS.ProcessEnv) => {
  const timeoutMs = ghTimeout(env.FACTORY_GH_TIMEOUT || "60");
  return Effect.fnUntraced(function* gh(args: readonly string[]) {
    if (!Number.isFinite(timeoutMs)) {
      return yield* new GhFailure({ exitCode: 125 });
    }
    const result = yield* runner
      .run({
        args,
        command: "gh",
        // A zero timeout leaves the Job's deadline as the limit.
        timeoutMs: timeoutMs || Number.MAX_SAFE_INTEGER,
      })
      .pipe(
        Effect.mapError((error) => {
          const exitCodes: Partial<Record<typeof error.kind, number>> = {
            spawn: 127,
            timeout: 124,
          };
          return new GhFailure({ exitCode: exitCodes[error.kind] ?? 1 });
        })
      );
    if (result.exitCode !== 0) {
      return yield* new GhFailure({ exitCode: result.exitCode });
    }
    return result.stdout;
  });
};

type Gh = ReturnType<typeof makeGh>;
type Review = "APPROVED" | "CHANGES_REQUESTED" | "PENDING";
type CI = ReturnType<typeof classifyChecksJson>;

const verdictFor = (
  ci: CI,
  draft: boolean,
  decision: Review,
  autoMerge: boolean
) => {
  if (ci === "pending") {
    return ["ci-pending", "CI ⏳"] as const;
  }
  if (ci === "red") {
    return ["ci-red", "checks failing — needs fix"] as const;
  }
  if (draft) {
    return [
      "ready-for-review",
      "CI green on draft — flip ready & request review",
    ] as const;
  }
  if (decision === "APPROVED") {
    return ["ready-to-merge", "APPROVED + CI green ✅"] as const;
  }
  if (autoMerge) {
    return ["auto-merge", "CI green ✅ (CI-as-gate, auto mode)"] as const;
  }
  if (decision === "CHANGES_REQUESTED") {
    return ["changes-requested", "address review feedback"] as const;
  }
  return ["needs-review", "awaiting human review (@gwkline)"] as const;
};

const retry = (env: NodeJS.ProcessEnv) => {
  const attempts = Number(env.FACTORY_RETRY_ATTEMPTS || "5");
  const delay = Number(env.FACTORY_RETRY_DELAY || "2");
  return Effect.retry({
    schedule: Schedule.exponential(
      Math.max(0, Number.isFinite(delay) ? delay : 0) * 1000
    ),
    times: Number.isSafeInteger(attempts) ? Math.max(0, attempts - 1) : 0,
  });
};

const readLabels = Effect.fnUntraced(function* readLabels(
  env: NodeJS.ProcessEnv
) {
  const fs = yield* FileSystem.FileSystem;
  const override = env.FACTORY_LIB_DIR || "/usr/local/lib/factory";
  const exists = yield* fs
    .exists(`${override}/factory.sh`)
    .pipe(Effect.orElseSucceed(() => false));
  const directory = exists
    ? override
    : fileURLToPath(new URL("../lib", import.meta.url));
  return yield* fs.readFileString(`${directory}/labels.json`).pipe(
    Effect.flatMap(Schema.decodeEffect(Labels)),
    Effect.filterOrFail(
      (labels) => labels.stuck !== "null",
      () => 78
    ),
    Effect.catch(() =>
      Console.error(
        `factory.sh: cannot read the label list from ${directory}/labels.json`
      ).pipe(Effect.andThen(Effect.fail(78)))
    )
  );
});

const merge = Effect.fnUntraced(function* merge(
  gh: Gh,
  repo: string,
  num: number
) {
  const files = yield* gh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/pulls/${num}/files?per_page=100`,
  ]).pipe(
    Effect.flatMap(Schema.decodeEffect(ChangedFiles)),
    Effect.orElseSucceed(() => null)
  );
  if (files === null) {
    return yield* log(
      `PR #${num}: cannot list its changed files — not merging`
    );
  }
  const paths = files
    .flat()
    .flatMap((file) => [file.filename, file.previous_filename ?? ""]);
  const protectedPaths = factoryProtectedPaths(paths.join("\n"))
    .trimEnd()
    .replaceAll("\n", " ");
  if (protectedPaths) {
    return yield* log(
      `PR #${num}: changes merge-gate paths (${protectedPaths}) — not merging; a human must`
    );
  }
  yield* log(`PR #${num}: auto-merge (squash) — CI green (auto mode)`);
  yield* gh([
    "pr",
    "merge",
    String(num),
    "-R",
    repo,
    "--squash",
    "--delete-branch",
  ]).pipe(
    Effect.asVoid,
    Effect.catch(() =>
      log(`PR #${num}: merge refused by GitHub — left open, see comment`)
    )
  );
});

interface Reviewer {
  readonly autoMerge: boolean;
  readonly dry: boolean;
  readonly gh: Gh;
  readonly needsReview: string;
  readonly repo: string;
}

const writeComment = Effect.fnUntraced(function* writeComment(
  gh: Gh,
  issue: string,
  num: number,
  body: string,
  repo: string
) {
  const comments = yield* gh([
    "api",
    "--paginate",
    "--slurp",
    `${issue}/comments`,
  ]).pipe(
    Effect.flatMap(Schema.decodeEffect(Comments)),
    Effect.orElseSucceed(() => [])
  );
  const existing = comments
    .flat()
    .find((row) => row.body?.includes(`factory:review:${num}`));
  if (existing) {
    yield* gh([
      "api",
      "-X",
      "PATCH",
      `repos/${repo}/issues/comments/${existing.id}`,
      "-f",
      `body=${body}`,
    ]);
    yield* log(`PR #${num}: updated review comment ${existing.id}`);
  } else {
    yield* gh(["api", "-X", "POST", `${issue}/comments`, "-f", `body=${body}`]);
    yield* log(`PR #${num}: posted review comment`);
  }
});

const reviewPR = Effect.fnUntraced(function* reviewPR(
  { autoMerge, dry, gh, needsReview, repo }: Reviewer,
  pr: PR
) {
  const { draft, head, number: num } = pr;
  const issue = `repos/${repo}/issues/${num}`;
  const linkedIssue = /^factory\/issue-(?<number>\d+)\//u.exec(head.ref)?.groups
    ?.number;
  const labels = (pr.labels ?? []).map((label) => label.name).join(",");
  const checks = yield* gh([
    "api",
    `repos/${repo}/commits/${head.sha}/check-runs`,
  ]).pipe(Effect.orElseSucceed(() => ""));
  const ci = classifyChecksJson(checks);
  const checksState = yield* Schema.decodeEffect(Checks)(checks).pipe(
    Effect.map(({ check_runs }) =>
      check_runs
        .map(
          ({ conclusion, status }) =>
            (conclusion === false ? status : (conclusion ?? status)) || ""
        )
        .join(",")
    ),
    Effect.orElseSucceed(() => "")
  );
  const reviews = gh(["api", `repos/${repo}/pulls/${num}/reviews`]).pipe(
    Effect.flatMap(Schema.decodeEffect(Reviews)),
    Effect.orElseSucceed(() => [])
  );
  const approved = (yield* reviews).some(({ state }) => state === "APPROVED");
  const changesRequested = (yield* reviews).some(
    ({ state }) => state === "CHANGES_REQUESTED"
  );
  const approval = approved ? "APPROVED" : "PENDING";
  const decision = changesRequested ? "CHANGES_REQUESTED" : approval;
  const [verdict, detail] = verdictFor(ci, draft, decision, autoMerge);
  yield* log(
    `issue #${linkedIssue ?? "?"} → PR #${num} (${head.ref}) draft=${draft} ci=${ci} review=${decision} labels=[${labels}] :: ${verdict}: ${detail}`
  );

  if (autoMerge && dry) {
    yield* log("auto-merge flag on but dry-run — would evaluate write actions");
  } else if (autoMerge && ci === "green") {
    if (draft) {
      yield* log(`PR #${num}: flipping draft → ready for review`);
      yield* gh(["pr", "ready", String(num), "-R", repo]).pipe(
        Effect.asVoid,
        Effect.catch(() =>
          log(`PR #${num}: could not flip ready (needs Pull requests: write)`)
        )
      );
    } else {
      yield* merge(gh, repo, num);
      if (!changesRequested && !labels.includes(needsReview)) {
        yield* gh([
          "api",
          "-X",
          "POST",
          `${issue}/labels`,
          "-f",
          `labels[]=${needsReview}`,
        ]).pipe(Effect.ignore);
        yield* log(`PR #${num}: labeled ${needsReview}`);
      }
    }
  }

  if (dry) {
    return yield* log(`PR #${num}: dry-run — no comment written`);
  }
  const body = `<!-- factory:review:${num} -->
## 🔍 Factory Review Status

| | |
|---|---|
| Verdict | ${verdict} |
| Detail | ${detail} |
| CI | ${ci} (${checksState || "none"}) |
| Review decision | ${decision} |
| Linked issue | #${linkedIssue ?? "n/a"} |

_Updated by factory-reviewer (auto-managed comment; do not edit)._`;
  yield* writeComment(gh, issue, num, body, repo);
});

export const runReviewer = Effect.fnUntraced(
  function* runReviewer(env: NodeJS.ProcessEnv) {
    const runner = yield* Process;
    const labels = yield* readLabels(env);
    const repo = env.FACTORY_REPO;
    if (!repo) {
      yield* Console.error("FACTORY_REPO required");
      return yield* Effect.fail(2);
    }
    const gh = makeGh(runner, env);
    const retryRead = retry(env);
    if (!env.GH_AUTH_SKIP) {
      yield* gh(["auth", "status"]).pipe(
        retryRead,
        Effect.catch(() =>
          log("gh auth failed").pipe(Effect.andThen(Effect.fail(1)))
        )
      );
    }
    const prs = yield* gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls?state=open&per_page=100`,
    ]).pipe(
      retryRead,
      Effect.catch(() =>
        log("cannot list open PRs").pipe(Effect.andThen(Effect.fail(1)))
      ),
      Effect.flatMap((json) =>
        json.trim() === ""
          ? Effect.succeed([])
          : Schema.decodeEffect(OpenPRs)(json).pipe(
              Effect.catch(() =>
                Console.error("[reviewer] invalid open PR list").pipe(
                  Effect.andThen(Effect.fail(4))
                )
              )
            )
      )
    );
    const reviewer = {
      autoMerge: env.FACTORY_REVIEWER_AUTO_MERGE === "true",
      dry: env.FACTORY_REVIEWER_DRY_RUN === "true",
      gh,
      needsReview: labels.needs_review,
      repo,
    };
    for (const pr of prs.flat()) {
      if (pr.head.ref.startsWith("factory/issue-")) {
        yield* reviewPR(reviewer, pr).pipe(
          Effect.mapError((error) => error.exitCode)
        );
      }
    }
    yield* log("done");
  },
  Effect.match({ onFailure: (code) => code, onSuccess: () => 0 })
);

const liveProcess = (ghBin: string | undefined) => {
  if (!ghBin) {
    return ProcessLive.pipe(Layer.provide(NodeServices.layer));
  }
  const override = Layer.effect(
    Spawner.ChildProcessSpawner,
    Spawner.ChildProcessSpawner.pipe(
      Effect.map((spawner) =>
        Spawner.make((command) =>
          spawner.spawn(
            ChildProcess.isStandardCommand(command) && command.command === "gh"
              ? ChildProcess.make(ghBin, command.args, command.options)
              : command
          )
        )
      )
    )
  ).pipe(Layer.provide(NodeServices.layer));
  return ProcessLive.pipe(Layer.provide(override));
};

if (import.meta.main) {
  NodeRuntime.runMain(
    runReviewer(process.env).pipe(
      Effect.provide(
        Layer.merge(NodeServices.layer, liveProcess(process.env.GH_BIN))
      ),
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    )
  );
}
