import {
  classifyChecksJson,
  factoryMedicMarker,
} from "@homelab/domain/factory-helpers";
import { Process, expectSuccess } from "@homelab/process";
import {
  Console,
  Data,
  DateTime,
  Duration,
  Effect,
  Option,
  Runtime,
  Schedule,
  Schema,
} from "effect";

const NullableString = Schema.optional(Schema.NullOr(Schema.String));
const Pull = Schema.Struct({
  base: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  created_at: NullableString,
  draft: Schema.Boolean,
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  number: Schema.Int,
});
const PullPages = Schema.Array(Schema.Array(Schema.Unknown));
const Comments = Schema.Array(
  Schema.Struct({
    body: NullableString,
    id: Schema.optional(Schema.Int),
  })
);
const CheckRuns = Schema.Struct({
  check_runs: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          completed_at: NullableString,
          conclusion: NullableString,
          name: NullableString,
        })
      )
    )
  ),
});
const Comparison = Schema.Struct({ ahead_by: Schema.Int });
const Reviews = Schema.Array(Schema.Struct({ state: Schema.String }));
const ReviewRequests = Schema.Struct({
  users: Schema.Array(Schema.Struct({ login: Schema.String })),
});
const Labels = Schema.Array(Schema.Struct({ name: Schema.String }));
const Issue = Schema.Struct({ labels: Schema.optional(Schema.NullOr(Labels)) });
const IssueSearch = Schema.Struct({ total_count: Schema.Int });
const CreatedIssue = Schema.Struct({ number: Schema.Int });

const RED = new Set([
  "failure",
  "timed_out",
  "action_required",
  "stale",
  "cancelled",
]);
const FILED = "factory:sweep:filed:";
const DRIFT = "factory:sweep:drift:";
const FIND_LINKED = /^factory\/issue-(?<issue>[0-9]+)\//u;

export interface SweepConfig {
  readonly repos: readonly string[];
  readonly dryRun: boolean;
  readonly pingAfterHours: number;
  readonly pingReviewer: string;
  readonly redGraceHours: number;
  readonly medicMax: number;
  readonly driftCommits: number;
  readonly now?: number;
  readonly skipAuth: boolean;
  readonly retryAttempts: number;
  readonly retryDelayMs: number;
  readonly timeoutMs: number;
  readonly labels: { readonly queued: string; readonly stuck: string };
}

class DriftWriteFailed extends Data.TaggedError("DriftWriteFailed")<{
  readonly exitCode: number;
}> {
  override readonly [Runtime.errorExitCode] = this.exitCode;
}

type GitHub = ReturnType<typeof github>;
type Pr = typeof Pull.Type;

const github = (process: Process["Service"], timeoutMs: number) => {
  const command = (...args: readonly string[]) =>
    process.run({ args, command: "gh", timeoutMs });
  const run = (...args: readonly string[]) =>
    Effect.flatMap(command(...args), expectSuccess);
  const read = <A, I>(schema: Schema.Codec<A, I>, ...args: readonly string[]) =>
    run("api", ...args).pipe(
      Effect.flatMap(({ stdout }) =>
        Schema.decodeEffect(Schema.fromJsonString(schema))(stdout)
      )
    );
  const write = (
    method: "POST" | "PATCH",
    endpoint: string,
    ...args: readonly string[]
  ) => run("api", "-X", method, endpoint, ...args);
  const writeDrift = (
    method: "POST" | "PATCH",
    endpoint: string,
    body: string
  ) =>
    command("api", "-X", method, endpoint, "-f", `body=${body}`).pipe(
      Effect.mapError(
        ({ kind }) =>
          new DriftWriteFailed({
            exitCode: kind === "timeout" ? 124 : 1,
          })
      ),
      Effect.flatMap(({ exitCode }) =>
        exitCode === 0
          ? Effect.void
          : Effect.fail(new DriftWriteFailed({ exitCode }))
      )
    );
  return { read, run, write, writeDrift };
};

const log = (message: string) => Console.log(`[sweeper] ${message}`);
const warn = (message: string) => Console.error(`[sweeper] ${message}`);
const epoch = (iso?: string | null) =>
  iso
    ? Option.map(DateTime.make(iso), (time) =>
        Math.trunc(DateTime.toEpochMillis(time) / 1000)
      )
    : Option.none();
const hoursSince = (now: number, then: number) =>
  Math.trunc((now - then) / 3600);

const driftWarning = Effect.fnUntraced(function* driftWarning(
  gh: GitHub,
  config: SweepConfig,
  repo: string,
  pr: Pr,
  id: number | undefined,
  drift: number
) {
  if (config.dryRun) {
    yield* log(`would warn ${repo}#${pr.number}: base drift ${drift} commits`);
    return;
  }
  const body = `<!-- ${DRIFT}${pr.number} -->
## ⏳ Base drift warning (factory sweeper)

Main has advanced ${drift} commits past this PR's base (\`${pr.base.ref}\`). The patch may stop
applying — rebase onto main.

_Auto-managed by factory-sweeper (do not edit)._`;
  const write =
    id === undefined
      ? gh.writeDrift(
          "POST",
          `repos/${repo}/issues/${pr.number}/comments`,
          body
        )
      : gh.writeDrift("PATCH", `repos/${repo}/issues/comments/${id}`, body);
  yield* write.pipe(
    Effect.tapError(() =>
      warn(`drift warning write failed for ${repo}#${pr.number}`)
    )
  );
  yield* log(
    `${id === undefined ? "posted" : "updated"} drift warning ${repo}#${pr.number} (${drift} commits)`
  );
});

const ping = Effect.fnUntraced(function* ping(
  gh: GitHub,
  config: SweepConfig,
  repo: string,
  pr: Pr,
  age: number | undefined
) {
  const pull = `repos/${repo}/pulls/${pr.number}`;
  const reviews = yield* Effect.orElseSucceed(
    gh.read(Reviews, `${pull}/reviews`),
    () => []
  );
  if (
    reviews.some(
      ({ state }) => state === "APPROVED" || state === "CHANGES_REQUESTED"
    )
  ) {
    yield* log(`skip ${repo}#${pr.number}: green, human gate in motion`);
    return;
  }
  if (age === undefined || age < config.pingAfterHours) {
    yield* log(
      `skip ${repo}#${pr.number}: green, awaiting human (${age ?? "?"}h < ${config.pingAfterHours}h)`
    );
    return;
  }
  const endpoint = `${pull}/requested_reviewers`;
  const requests = yield* Effect.orElseSucceed(
    gh.read(ReviewRequests, endpoint),
    () => ({ users: [] })
  );
  if (requests.users.some(({ login }) => login === config.pingReviewer)) {
    yield* log(
      `skip ${repo}#${pr.number}: review already requested from ${config.pingReviewer}`
    );
    return;
  }
  if (config.dryRun) {
    yield* log(`would ping ${repo}#${pr.number}: green ${age}h awaiting human`);
    return;
  }
  yield* gh
    .write("POST", endpoint, "-F", `reviewers[]=${config.pingReviewer}`)
    .pipe(
      Effect.matchEffect({
        onFailure: () =>
          warn(`skip ${repo}#${pr.number}: review-request write refused`),
        onSuccess: () =>
          log(
            `pinged ${repo}#${pr.number}: green ${age}h, requested review from ${config.pingReviewer}`
          ),
      })
    );
});

const fileFix = Effect.fnUntraced(function* fileFix(
  gh: GitHub,
  config: SweepConfig,
  repo: string,
  pr: Pr,
  details: {
    readonly linked?: string;
    readonly reason: string;
    readonly checks: string;
    readonly drift: number;
  }
) {
  const marker = `${FILED}${pr.number}`;
  const existing = yield* Effect.orElseSucceed(
    gh.read(
      IssueSearch,
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=repo:${repo} is:issue "${marker}" in:body`
    ),
    () => ({ total_count: 0 })
  );
  if (existing.total_count !== 0) {
    yield* log(
      `skip filing ${repo}#${pr.number}: fix issue already exists (search)`
    );
    return;
  }
  if (config.dryRun) {
    yield* log(
      `would file fix issue for ${repo}#${pr.number}: ${details.reason}`
    );
    return;
  }
  const linked = details.linked ? `#${details.linked}` : "n/a";
  const driftRow =
    details.drift > config.driftCommits
      ? `| Base drift | main is ${details.drift} commits ahead of the PR base — rebase before fixing |\n`
      : "";
  const checks = details.checks
    ? `\n**Failing checks:**\n${details.checks}\n`
    : "";
  const body = `<!-- ${marker} -->
## 🔧 Factory Fix Queued

Stalled factory PR #${pr.number} (linked issue: ${linked}) is ci-red and the medic gave up: ${details.reason}

| | |
|---|---|
| Stalled PR | #${pr.number} (\`${pr.head.ref}\`) |
| Linked issue | ${linked} |
${driftRow}${checks}
**Scope:** repair the stalled change so CI passes. Land the fix as a **new PR**
for this issue — do not push to #${pr.number}; a human stays the merge gate there.

_Auto-filed by factory-sweeper (idempotent via the HTML marker above)._`;
  const { queued } = config.labels;
  yield* Effect.ignore(
    gh.write(
      "POST",
      `repos/${repo}/labels`,
      "-f",
      `name=${queued}`,
      "-f",
      "color=0e8a16",
      "-f",
      "description=factory: queued work (orchestrator picks up)"
    )
  );
  const issue = yield* Effect.option(
    gh.read(
      CreatedIssue,
      "-X",
      "POST",
      `repos/${repo}/issues`,
      "-f",
      `title=[factory] repair stalled PR #${pr.number} (ci-red)`,
      "-f",
      `body=${body}`,
      "-F",
      `labels[]=${queued}`
    )
  );
  if (Option.isNone(issue)) {
    yield* warn(`${repo}#${pr.number}: fix-issue write failed`);
    yield* warn(`${repo}#${pr.number}: could not file fix issue`);
    return;
  }
  const { number } = issue.value;
  yield* gh
    .write(
      "POST",
      `repos/${repo}/issues/${pr.number}/comments`,
      "-f",
      `body=<!-- ${marker} -->
🔧 Factory sweeper: PR stuck ci-red (${details.reason}) — filed fix issue #${number} (${queued}). The human merge gate is untouched.`
    )
    .pipe(
      Effect.catch(() =>
        warn(
          `warn: PR marker comment write failed for ${repo}#${pr.number} (search backstop prevents re-file)`
        )
      )
    );
  yield* log(
    `filed fix issue #${number} for ${repo}#${pr.number}: ${details.reason}`
  );
});

const sweepStaleRed = Effect.fnUntraced(function* sweepStaleRed(
  gh: GitHub,
  config: SweepConfig,
  repo: string,
  pr: Pr,
  {
    comments,
    drift,
    failures,
  }: {
    readonly comments: typeof Comments.Type;
    readonly drift: number;
    readonly failures: NonNullable<(typeof CheckRuns.Type)["check_runs"]>;
  }
) {
  const ref = `${repo}#${pr.number}`;
  const linked = FIND_LINKED.exec(pr.head.ref)?.groups?.issue;
  let stuck = false;
  if (linked !== undefined) {
    const issue = yield* Effect.option(
      gh.read(Issue, `repos/${repo}/issues/${linked}`)
    );
    if (Option.isNone(issue)) {
      yield* warn(`skip ${ref}: linked-issue read failed`);
      return;
    }
    stuck =
      issue.value.labels?.some(({ name }) => name === config.labels.stuck) ??
      false;
  }
  const medic = factoryMedicMarker(pr.head.sha, "failed");
  let retries = 0;
  if (Option.isSome(medic)) {
    for (const { body } of comments) {
      retries += (body ?? "").split(medic.value).length - 1;
    }
  }
  let reason: string;
  if (stuck) {
    reason = `linked issue #${linked} is factory/stuck (medic exhausted)`;
  } else if (retries >= config.medicMax) {
    reason = `medic retries exhausted (${retries}/${config.medicMax})`;
  } else if (retries === 0) {
    reason = "no medic retry markers exist (nothing is tending this PR)";
  } else {
    yield* log(
      `skip ${ref}: stale red, medic still retrying (${retries}/${config.medicMax})`
    );
    return;
  }
  const checks = failures
    .map(({ name, conclusion }) => `- ${name || "check"}: ${conclusion}`)
    .join("\n")
    .replaceAll("\r", "");
  yield* fileFix(gh, config, repo, pr, {
    ...(linked === undefined ? {} : { linked }),
    checks,
    drift,
    reason,
  });
});

const sweepPull = Effect.fnUntraced(function* sweepPull(
  gh: GitHub,
  config: SweepConfig,
  repo: string,
  pr: Pr,
  now: number
) {
  const ref = `${repo}#${pr.number}`;
  if (pr.draft) {
    yield* log(`skip ${ref}: draft (worker still drafting)`);
    return;
  }
  const comments = yield* Effect.option(
    gh.read(Comments, `repos/${repo}/issues/${pr.number}/comments?per_page=100`)
  );
  if (Option.isNone(comments)) {
    yield* warn(`skip ${ref}: comment read failed`);
    return;
  }
  const checkRuns = yield* Effect.option(
    gh.run("api", `repos/${repo}/commits/${pr.head.sha}/check-runs`).pipe(
      Effect.flatMap(({ stdout }) =>
        Schema.decodeEffect(Schema.fromJsonString(CheckRuns))(stdout).pipe(
          Effect.map(({ check_runs }) => ({
            runs: check_runs ?? [],
            verdict: classifyChecksJson(stdout),
          }))
        )
      )
    )
  );
  if (Option.isNone(checkRuns)) {
    yield* warn(`skip ${ref}: check-runs read failed`);
    return;
  }
  const { runs, verdict } = checkRuns.value;
  const drift = yield* Effect.orElseSucceed(
    gh
      .read(Comparison, `repos/${repo}/compare/${pr.base.sha}...main`)
      .pipe(Effect.map(({ ahead_by }) => ahead_by)),
    () => 0
  );
  if (drift > config.driftCommits) {
    const id = comments.value.find(({ body }) => body?.includes(DRIFT))?.id;
    yield* driftWarning(gh, config, repo, pr, id, drift);
  }
  if (verdict !== "green" && verdict !== "red") {
    yield* log(`skip ${ref}: ci=${verdict}`);
    return;
  }
  if (comments.value.some(({ body }) => body?.includes(FILED))) {
    yield* log(`skip ${ref}: fix issue already filed`);
    return;
  }
  const created = epoch(pr.created_at);
  if (verdict === "green") {
    yield* ping(
      gh,
      config,
      repo,
      pr,
      created.pipe(
        Option.map((time) => hoursSince(now, time)),
        Option.getOrUndefined
      )
    );
    return;
  }
  const failures = runs.filter(({ conclusion }) => RED.has(conclusion ?? ""));
  let latest = "";
  for (const { completed_at } of failures) {
    if (completed_at && completed_at > latest) {
      latest = completed_at;
    }
  }
  const red = Option.orElse(epoch(latest), () => created);
  if (Option.isNone(red)) {
    yield* warn(`skip ${ref}: red but no usable timestamp`);
    return;
  }
  const redAge = hoursSince(now, red.value);
  if (redAge < config.redGraceHours) {
    yield* log(
      `fresh-red ${ref}: red ${redAge}h < ${config.redGraceHours}h — leaving for medic`
    );
    return;
  }
  yield* sweepStaleRed(gh, config, repo, pr, {
    comments: comments.value,
    drift,
    failures,
  });
});

export const sweep = Effect.fnUntraced(function* sweep(config: SweepConfig) {
  const gh = github(yield* Process, config.timeoutMs);
  if (!config.skipAuth) {
    yield* gh.run("auth", "status").pipe(
      Effect.retry(
        Schedule.recurs(config.retryAttempts - 1).pipe(
          Schedule.addDelay(({ attempt }) =>
            Effect.succeed(
              Duration.millis(config.retryDelayMs * 2 ** (attempt - 1))
            )
          )
        )
      ),
      Effect.tapError(() => warn("gh auth failed")),
      Effect.mapError(() => ({ _tag: "AuthFailed" as const }))
    );
  }
  const now =
    config.now ??
    Math.trunc(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
  for (const repo of config.repos) {
    yield* log(`scanning ${repo}`);
    const pages = yield* Effect.orElseSucceed(
      gh.read(
        PullPages,
        "--paginate",
        "--slurp",
        `repos/${repo}/pulls?state=open&per_page=100`
      ),
      () => []
    );
    const decode = Schema.decodeUnknownOption(Pull);
    for (const row of pages.flat()) {
      const pr = decode(row);
      if (Option.isSome(pr) && pr.value.head.ref.startsWith("factory/issue-")) {
        yield* sweepPull(gh, config, repo, pr.value, now);
      }
    }
  }
  yield* log("done");
});
