import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { classifyChecksJson } from "@homelab/domain/factory-helpers";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import {
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import { ChildProcess } from "effect/process";
import * as Spawner from "effect/process/ChildProcessSpawner";

import { failureComment, marker, repairBrief } from "./repair.ts";
import type { Repair } from "./repair.ts";

const Pull = Schema.Struct({
  head: Schema.Struct({ ref: Schema.String, sha: Schema.NonEmptyString }),
  number: Schema.Int,
});
const Labels = Schema.fromJsonString(
  Schema.Struct({
    in_progress: Schema.NonEmptyString,
    queued: Schema.NonEmptyString,
    stuck: Schema.NonEmptyString,
  })
);
const Issue = Schema.fromJsonString(
  Schema.Struct({
    labels: Schema.Array(Schema.Struct({ name: Schema.String })),
  })
);
const Wip = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ number: Schema.Int }))
);
const Checks = Schema.fromJsonString(
  Schema.Struct({
    check_runs: Schema.Array(
      Schema.Struct({
        conclusion: Schema.optional(Schema.NullOr(Schema.String)),
        name: Schema.optional(Schema.String),
        output: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              summary: Schema.optional(Schema.NullOr(Schema.String)),
            })
          )
        ),
        status: Schema.optional(Schema.String),
      })
    ),
  })
);
const Comment = Schema.Struct({ body: Schema.String });
const Json = Schema.fromJsonString(Schema.Unknown);
const red = new Set([
  "failure",
  "timed_out",
  "action_required",
  "stale",
  "cancelled",
]);

const log = (message: string) => Console.log(`[medic] ${message}`);
const warn = (message: string) => Console.error(`[medic] WARN: ${message}`);
const record = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input);

const objects = function* objects(
  input: unknown
): Generator<Record<string, unknown>> {
  if (Array.isArray(input)) {
    for (const value of input) {
      yield* objects(value);
    }
  } else if (record(input)) {
    yield input;
    for (const value of Object.values(input)) {
      yield* objects(value);
    }
  }
};

const readLabels = Effect.fnUntraced(function* readLabels(
  env: NodeJS.ProcessEnv
) {
  const fs = yield* FileSystem.FileSystem;
  const override = env.FACTORY_LIB_DIR || "/usr/local/lib/factory";
  const legacyLib = yield* fs
    .exists(`${override}/factory.sh`)
    .pipe(Effect.orElseSucceed(() => false));
  const directory = legacyLib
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

const timeout = (value: string) => {
  const groups = /^(?<amount>\d+(?:\.\d*)?|\.\d+)(?<unit>[smhd]?)$/u.exec(
    value
  )?.groups;
  const units: Readonly<Record<string, number>> = {
    d: 86_400_000,
    h: 3_600_000,
    m: 60_000,
  };
  return groups
    ? Number(groups.amount) * (units[groups.unit ?? ""] ?? 1000)
    : Number.NaN;
};

const runGh = (runner: Process["Service"], env: NodeJS.ProcessEnv) =>
  Effect.fnUntraced(function* gh(args: readonly string[]) {
    const timeoutMs = timeout(env.FACTORY_GH_TIMEOUT || "60");
    if (!Number.isFinite(timeoutMs)) {
      return yield* Effect.fail(125);
    }
    if (env.MEDIC_TRACE && args[0] !== "auth") {
      yield* Console.error(
        `+ gh ${args[0]}${args[0] === "issue" ? ` ${args[1]}` : ""}`
      );
    }
    const result = yield* runner
      .run({
        args,
        command: "gh",
        timeoutMs: timeoutMs || Number.MAX_SAFE_INTEGER,
      })
      .pipe(
        Effect.mapError((error) => {
          const codes: Partial<Record<typeof error.kind, number>> = {
            spawn: 127,
            timeout: 124,
          };
          return codes[error.kind] ?? 1;
        })
      );
    if (result.exitCode !== 0) {
      return yield* Effect.fail(result.exitCode);
    }
    return result.stdout;
  });

const emptyOnFailure = Effect.orElseSucceed(() => "");
const retryAuth = (env: NodeJS.ProcessEnv) => {
  const attempts = Number(env.FACTORY_RETRY_ATTEMPTS || "5");
  const delay = Number(env.FACTORY_RETRY_DELAY || "2");
  return Effect.retry({
    schedule: Schedule.exponential(
      Math.max(0, Number.isFinite(delay) ? delay : 0) * 1000
    ),
    times: Number.isSafeInteger(attempts) ? Math.max(0, attempts - 1) : 0,
  });
};

const integer = (value: string) =>
  /^[+-]?\d+$/u.test(value.trim()) ? Number(value) : Number.NaN;

const checkDetails = (json: string) => {
  const checks =
    Option.getOrUndefined(Schema.decodeOption(Checks)(json))?.check_runs ?? [];
  const failures = checks.filter((check) => red.has(check.conclusion ?? ""));
  return {
    logs: failures
      .map(
        (check) =>
          `-- ${check.name ?? ""} --\n${[
            ...(check.output?.summary ?? "no log captured"),
          ]
            .slice(0, 2000)
            .join("")}`
      )
      .join("\n\n"),
    names: failures.map((check) => check.name ?? "").join(", "),
    statuses: checks
      .map((check) => check.conclusion ?? check.status ?? "")
      .join(","),
  };
};

const diffPrefix = (diff: string) =>
  new TextDecoder()
    .decode(new TextEncoder().encode(diff).subarray(0, 20_000))
    .replace(/\n+$/u, "");

export const runMedic = Effect.fnUntraced(
  function* runMedic(env: NodeJS.ProcessEnv) {
    const repo = env.FACTORY_REPO;
    if (!repo) {
      yield* Console.error("[medic] FACTORY_REPO required");
      return yield* Effect.fail(2);
    }
    const dry = env.FACTORY_MEDIC_DRY_RUN === "true";
    const maxAttempts = env.FACTORY_MEDIC_MAX_ATTEMPTS || "3";
    const maxConcurrent = env.FACTORY_MEDIC_MAX_CONCURRENT || "1";
    const skipped = new Set(env.MEDIC_SKIP_ISSUES?.split(","));
    const labels = yield* readLabels(env);
    const gh = runGh(yield* Process, env);
    if (!env.GH_AUTH_SKIP) {
      yield* gh(["auth", "status"]).pipe(
        retryAuth(env),
        Effect.catch(() =>
          log("gh auth failed").pipe(Effect.andThen(Effect.fail(1)))
        )
      );
    }

    const root = `repos/${repo}`;
    const api = (path: string) => gh(["api", `${root}/${path}`]);
    const paged = (path: string) =>
      gh(["api", "--paginate", "--slurp", `${root}/${path}`]);
    const pulls = yield* paged("pulls?state=open&per_page=100").pipe(
      emptyOnFailure
    );
    const prs = pulls.trim()
      ? yield* Schema.decodeEffect(Json)(pulls).pipe(Effect.mapError(() => 4))
      : [];
    const wip = yield* api(
      `issues?labels=${labels.in_progress}&state=open&per_page=100`
    ).pipe(
      Effect.flatMap(Schema.decodeEffect(Wip)),
      Effect.orElseSucceed(() => [])
    );
    const inFlight = wip.filter(
      (issue) => !skipped.has(String(issue.number))
    ).length;
    if (inFlight >= integer(maxConcurrent)) {
      yield* log(
        `${inFlight} repair(s) already in flight (cap ${maxConcurrent}) — nothing to do`
      );
      return;
    }

    const edit = (issue: string, ...args: readonly string[]) =>
      gh(["issue", "edit", issue, "-R", repo, ...args]);
    const commentOnIssue = (issue: string, body: string) =>
      gh(["issue", "comment", issue, "-R", repo, `--body=${body}`]);
    const commentOnPr = (pr: Repair, body: string) =>
      gh([
        "api",
        "-X",
        "POST",
        `${root}/issues/${pr.number}/comments`,
        "-f",
        `body=${body}`,
      ]).pipe(Effect.asVoid);
    const count = (pr: Repair, state: "queued" | "failed") =>
      paged(`issues/${pr.number}/comments`).pipe(
        emptyOnFailure,
        Effect.flatMap(
          Effect.fnUntraced(function* countMarkers(json) {
            if (!json.trim()) {
              return Number.NaN;
            }
            const text = marker(pr.sha, state);
            const decoded = yield* Schema.decodeEffect(Json)(json).pipe(
              Effect.mapError(() => 4)
            );
            return [...objects(decoded)].filter((obj) => {
              const comment = Option.getOrUndefined(
                Schema.decodeUnknownOption(Comment)(obj)
              );
              return comment?.body.includes(text);
            }).length;
          })
        )
      );

    const processPull = Effect.fnUntraced(function* processPull(pr: Repair) {
      const checkPath = `commits/${pr.sha}/check-runs`;
      const checks = yield* api(checkPath).pipe(emptyOnFailure);
      if (classifyChecksJson(checks) !== "red") {
        return false;
      }
      const details = checkDetails(checks);
      yield* log(
        `PR #${pr.number} (${pr.branch}) is ci-red — checks: ${details.statuses || "unknown"}`
      );
      const issue = /^factory\/issue-(?<issue>\d+)\//u.exec(pr.branch)?.groups
        ?.issue;
      if (!issue) {
        yield* log(
          `PR #${pr.number}: cannot map branch ${pr.branch} to a linked issue — skipping`
        );
        return false;
      }
      const issueLabels = yield* api(`issues/${issue}`).pipe(
        Effect.flatMap(Schema.decodeEffect(Issue)),
        Effect.map((entry) => entry.labels.map((label) => label.name)),
        Effect.orElseSucceed((): readonly string[] => [])
      );
      const blocked = [labels.in_progress, labels.queued, labels.stuck].find(
        (label) => issueLabels.includes(label)
      );
      if (blocked) {
        yield* log(`issue #${issue} already ${blocked} — skipping`);
        return false;
      }

      if ((yield* count(pr, "queued")) > 0) {
        yield* log(
          `PR #${pr.number}: head ${pr.sha} still red after a queued repair — recording failed attempt`
        );
        if (
          !dry &&
          !(yield* commentOnPr(pr, failureComment(pr.sha)).pipe(
            Effect.option,
            Effect.map(Option.isSome)
          ))
        ) {
          yield* warn(
            `could not record the failed attempt on PR #${pr.number} — skipping this tick`
          );
          return false;
        }
      }
      const attempts = yield* count(pr, "failed");
      if (attempts >= integer(maxAttempts)) {
        yield* log(
          `PR #${pr.number}: ${attempts} failed attempts at head ${pr.sha} (budget ${maxAttempts}) — escalating`
        );
        yield* log(
          `PR #${pr.number}: gave up — handing issue #${issue} to a human as ${labels.stuck}`
        );
        if (!dry) {
          yield* edit(issue, "--add-label", labels.stuck);
          yield* commentOnIssue(
            issue,
            `🩺🚨 Factory medic gave up: ${attempts} consecutive failed repair attempts on PR #${pr.number} at head \`${pr.sha}\` — labeled \`${labels.stuck}\`. A human takes it from here.`
          );
        }
        return false;
      }

      const diff = yield* api(`pulls/${pr.number}.diff`).pipe(emptyOnFailure);
      const brief = repairBrief({
        diff: diffPrefix(diff),
        logs: details.logs,
        names: details.names,
        repair: pr,
        repo,
      });
      if (dry) {
        yield* log(
          `PR #${pr.number}: dry-run — would queue repair for issue #${issue} with brief:`
        );
        yield* Console.log(brief.split("\n").slice(0, 12).join("\n"));
        return false;
      }
      const posted = yield* commentOnPr(pr, brief).pipe(Effect.option);
      if (Option.isNone(posted)) {
        yield* warn(
          `could not post the medic brief on PR #${pr.number} — skipping this tick`
        );
        return false;
      }
      const queued = yield* edit(
        issue,
        "--remove-label",
        labels.stuck,
        "--add-label",
        labels.queued
      ).pipe(
        Effect.catch(() => edit(issue, "--add-label", labels.queued)),
        Effect.option
      );
      if (Option.isNone(queued)) {
        yield* warn(`could not queue issue #${issue} — skipping this tick`);
        return false;
      }
      const attempt = `${(attempts || 0) + 1}/${maxAttempts}`;
      yield* commentOnIssue(
        issue,
        `🩺 ci-red detected on PR #${pr.number} — medic repair queued (attempt ${attempt}, pinned to head \`${pr.sha}\`).`
      );
      yield* log(
        `issue #${issue}: repair queued for PR #${pr.number} (attempt ${attempt})`
      );
      return true;
    });

    for (const object of objects(prs)) {
      const pull = Option.getOrUndefined(
        Schema.decodeUnknownOption(Pull)(object)
      );
      if (
        pull?.head.ref.startsWith("factory/issue-") &&
        (yield* processPull({
          branch: pull.head.ref,
          number: pull.number,
          sha: pull.head.sha,
        }))
      ) {
        yield* log("sweep complete — 1 repair(s) queued");
        return;
      }
    }
    yield* log("sweep complete — nothing new queued");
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

const [, invoked] = process.argv;
if (invoked && pathToFileURL(realpathSync(invoked)).href === import.meta.url) {
  NodeRuntime.runMain(
    runMedic(process.env).pipe(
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
