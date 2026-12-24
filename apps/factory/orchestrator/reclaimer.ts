import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  isFactoryReclaimerExcluded,
  planFactoryReclaimerTick,
} from "@homelab/domain/factory-reclaimer";
import type {
  FactoryReclaimerAction,
  FactoryReclaimerCandidate,
  FactoryReclaimerRead,
} from "@homelab/domain/factory-reclaimer";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import {
  Clock,
  Console,
  Data,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Result,
  Runtime,
  Schedule,
  Schema,
} from "effect";
import { ChildProcess } from "effect/process";
import {
  ChildProcessSpawner,
  make as makeSpawner,
} from "effect/process/ChildProcessSpawner";

const labelSchema = Schema.Struct({
  draft_pr: Schema.String,
  failed: Schema.String,
  in_progress: Schema.String,
  queued: Schema.String,
  stuck: Schema.String,
});
type Labels = typeof labelSchema.Type;
const decodeLabels = Schema.decodeEffect(Schema.fromJsonString(labelSchema));
const issueSchema = Schema.Struct({
  labels: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String })))
  ),
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  pull_request: Schema.optional(Schema.Unknown),
  title: Schema.String,
});
const decodeIssues = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Array(issueSchema)))
);
const decodeComments = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ body: Schema.optional(Schema.NullOr(Schema.String)) })
    )
  )
);
const decodePrCount = Schema.decodeEffect(
  Schema.Trimmed.check(Schema.isPattern(/^\d+$/u))
);

class ReclaimerError extends Data.TaggedError("ReclaimerError")<{
  readonly code: number;
  readonly message: string;
}> {
  override readonly [Runtime.errorExitCode] = this.code;
}

const fail = (message: string, code = 1) =>
  Effect.fail(new ReclaimerError({ code, message }));

const read = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<FactoryReclaimerRead<A>, never, R> =>
  Effect.result(effect).pipe(
    Effect.map((result) =>
      Result.isSuccess(result)
        ? { _tag: "success", value: result.success }
        : { _tag: "failure" }
    )
  );

const loadLabels = Effect.gen(function* readLabels() {
  const fs = yield* FileSystem.FileSystem;
  const lib = process.env.FACTORY_LIB_DIR || "/usr/local/lib/factory";
  const dir = (yield* fs.exists(path.join(lib, "factory.sh")))
    ? lib
    : path.join(import.meta.dirname, "../lib");
  return yield* fs.readFileString(path.join(dir, "labels.json")).pipe(
    Effect.flatMap(decodeLabels),
    Effect.catch(() =>
      fail(`factory.sh: cannot read the label list from ${dir}/labels.json`, 78)
    )
  );
});

const timeoutMillis = (value: string): number | undefined => {
  const match = /^(?<value>\d+(?:\.\d*)?|\.\d+)(?<unit>[smhd]?)$/u.exec(value);
  if (!match?.groups) {
    return undefined;
  }
  const units = { d: 86_400, h: 3600, m: 60, s: 1 };
  const unit = Object.entries(units).find(
    ([key]) => key === match.groups?.unit
  );
  return Number(match.groups.value) * (unit?.[1] ?? 1) * 1000;
};

const runGh = Effect.fnUntraced(function* runGhCommand(
  args: readonly string[]
) {
  const runner = yield* Process;
  const timeoutMs = timeoutMillis(process.env.FACTORY_GH_TIMEOUT || "60");
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return yield* fail("[reclaimer] invalid FACTORY_GH_TIMEOUT", 125);
  }
  const result = yield* runner
    .run({
      args,
      command: "gh",
      timeoutMs: timeoutMs || 2_147_483_647,
    })
    .pipe(
      Effect.catch((error) => {
        const exitCodes = { spawn: 127, timeout: 124 };
        const code =
          error.kind === "spawn" || error.kind === "timeout"
            ? exitCodes[error.kind]
            : 1;
        return fail(`[reclaimer] gh ${args[0]} failed`, code);
      })
    );
  if (result.exitCode !== 0) {
    return yield* fail(`[reclaimer] gh ${args[0]} failed`, result.exitCode);
  }
  return result.stdout;
});

const authenticate = Effect.gen(function* authenticateGh() {
  if (!process.env.GH_AUTH_SKIP) {
    const baseDelay = Number(process.env.FACTORY_RETRY_DELAY || "2");
    yield* runGh(["auth", "status"]).pipe(
      Effect.retry({
        schedule: Schedule.exponential(`${baseDelay} seconds`),
        times: Math.max(
          0,
          Number(process.env.FACTORY_RETRY_ATTEMPTS || "5") - 1
        ),
      }),
      Effect.catch(() => fail("[reclaimer] gh auth failed"))
    );
  }
});

const listCandidates = (repo: string, failedLabel: string) =>
  runGh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/issues?labels=${failedLabel}&state=open&per_page=100&sort=updated&direction=asc`,
  ]).pipe(
    Effect.flatMap(decodeIssues),
    Effect.map((pages) =>
      pages.flat().map((issue): FactoryReclaimerCandidate => ({
        isPullRequest:
          issue.pull_request !== undefined && issue.pull_request !== null,
        labels: issue.labels?.map(({ name }) => name) ?? [],
        number: issue.number,
        title: issue.title,
      }))
    ),
    read
  );

const observeCandidate = Effect.fnUntraced(function* readCandidate(
  repo: string,
  candidate: FactoryReclaimerCandidate
) {
  const issue = candidate.number;
  const openPullRequest = yield* runGh([
    "pr",
    "list",
    "-R",
    repo,
    "--head",
    `factory/issue-${issue}/code-pr`,
    "--state",
    "open",
    "--json",
    "number",
    "--jq",
    "length",
  ]).pipe(
    Effect.map((output) => output.trim()),
    Effect.flatMap(decodePrCount),
    Effect.map((count) => count !== "0"),
    read
  );
  const comments =
    openPullRequest._tag === "success" && !openPullRequest.value
      ? yield* runGh([
          "api",
          `repos/${repo}/issues/${issue}/comments?per_page=100`,
        ]).pipe(
          Effect.flatMap(decodeComments),
          Effect.map((items) => items.map(({ body }) => body ?? null)),
          read
        )
      : { _tag: "failure" as const };
  return { candidate, comments, openPullRequest };
});

const applyAction = Effect.fnUntraced(function* writeAction(
  { issue, kind, reason, repo }: FactoryReclaimerAction,
  labels: Labels,
  dryRun: boolean
) {
  const requeue = kind === "requeue";
  if (dryRun) {
    return yield* Console.log(
      `[reclaimer] would ${requeue ? "requeue" : "park"} ${repo}#${issue}: ${reason}`
    );
  }
  const now = yield* DateTime.now;
  const timestamp = DateTime.formatIso(now).replace(/\.\d{3}Z$/u, "Z");
  const prefix = `<!-- factory:reclaim:${issue}:${timestamp} -->`;
  if (!requeue) {
    yield* runGh([
      "api",
      "-X",
      "POST",
      `repos/${repo}/labels`,
      "-f",
      `name=${labels.stuck}`,
      "-f",
      "color=ededed",
      "-f",
      "description=factory: needs human review",
    ]).pipe(Effect.ignore);
  }
  yield* runGh([
    "issue",
    "edit",
    String(issue),
    "-R",
    repo,
    ...(requeue
      ? ["--remove-label", labels.failed, "--add-label", labels.queued]
      : ["--add-label", labels.stuck]),
  ]);
  const body = requeue
    ? `${prefix}
## ♻️ Factory Reclaim

Re-queued for another attempt: ${reason}`
    : `${prefix}
## 🛑 Factory Stuck

Parked for human review: ${reason}

_Remove \`factory/stuck\` + \`factory/failed\` (or relabel \`factory/queued\`) to retry._`;
  yield* runGh(["issue", "comment", String(issue), "-R", repo, "--body", body]);
  yield* Console.log(
    `[reclaimer] ${requeue ? "requeued" : "stuck"} ${repo}#${issue}: ${reason}`
  );
});

const reclaim = Effect.gen(function* reclaimTick() {
  const labels = yield* loadLabels;
  const repositories = process.env.FACTORY_REPOS;
  if (!repositories) {
    return yield* fail(
      "FACTORY_REPOS required (comma-separated owner/name)",
      2
    );
  }
  const maxAttempts = Number(process.env.RECLAIMER_MAX_ATTEMPTS || "4");
  const cooldownHours = Number(process.env.RECLAIMER_COOLDOWN_H || "24");
  const dryRun = process.env.FACTORY_RECLAIM_DRY_RUN === "true";
  const excludedLabels = [
    labels.stuck,
    labels.queued,
    labels.in_progress,
    labels.draft_pr,
  ];
  yield* authenticate;
  const nowEpochSeconds = Math.trunc((yield* Clock.currentTimeMillis) / 1000);
  for (const value of repositories.split(",")) {
    const repo = value.replaceAll(/\s/gu, "");
    if (!repo) {
      continue;
    }
    yield* Console.log(`[reclaimer] scanning ${repo}`);
    const candidates = yield* listCandidates(repo, labels.failed);
    if (candidates._tag === "failure") {
      continue;
    }
    for (const candidate of candidates.value) {
      if (isFactoryReclaimerExcluded(candidate, excludedLabels)) {
        continue;
      }
      const observed = yield* observeCandidate(repo, candidate);
      const { action, skipped } = planFactoryReclaimerTick({
        cooldownHours,
        excludedLabels,
        maxAttempts,
        nowEpochSeconds,
        repositories: [
          { candidates: { _tag: "success", value: [observed] }, repo },
        ],
      });
      if (action !== null) {
        yield* applyAction(action, labels, dryRun);
        return yield* Console.log("[reclaimer] done (acted: 1)");
      }
      for (const skip of skipped) {
        const prefix = `[reclaimer] skip ${repo}#${candidate.number}`;
        switch (skip.reason) {
          case "open-pr-read-failed": {
            yield* Console.error(`${prefix}: open-PR read failed`);
            break;
          }
          case "comments-read-failed": {
            yield* Console.error(`${prefix}: comment read failed`);
            break;
          }
          case "cooling-down": {
            yield* Console.log(
              `${prefix}: cooling down (${skip.ageHours}h < ${cooldownHours}h)`
            );
            break;
          }
          default: {
            break;
          }
        }
      }
    }
  }
  yield* Console.log("[reclaimer] done (acted: 0)");
});

const ghSpawner = Layer.effect(
  ChildProcessSpawner,
  Effect.gen(function* configureGhSpawner() {
    const spawner = yield* ChildProcessSpawner;
    const binary = process.env.GH_BIN || "gh";
    return makeSpawner((command) =>
      spawner.spawn(
        ChildProcess.isStandardCommand(command) && command.command === "gh"
          ? ChildProcess.make(binary, command.args, command.options)
          : command
      )
    );
  })
);

if (import.meta.main) {
  const appLayer = ProcessLive.pipe(
    Layer.provide(ghSpawner),
    Layer.provideMerge(NodeServices.layer)
  );
  NodeRuntime.runMain(
    reclaim.pipe(
      Effect.tapError(({ message }) => Console.error(message)),
      Effect.provide(appLayer)
    ),
    { disableErrorReporting: true }
  );
}
