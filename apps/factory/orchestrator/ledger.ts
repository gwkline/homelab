import type { FactoryMarkerStatus } from "@homelab/domain/factory-github";
import {
  classifyChecksJson,
  factoryMarkerBody,
  FactoryRunMarkerPrefix,
} from "@homelab/domain/factory-helpers";
import { Clock, Console, Effect, Schema } from "effect";

import { TickFailure, trimOutput } from "./commands.ts";
import type { TickCommands } from "./commands.ts";

const LabelList = Schema.Struct({
  draft_pr: Schema.String,
  failed: Schema.String,
  in_progress: Schema.String,
  queued: Schema.String,
  stuck: Schema.NonEmptyString,
});
export const decodeLabels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LabelList)
);
export type Labels = typeof LabelList.Type;

const Pulls = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      headRefOid: Schema.String,
      number: Schema.Int,
    })
  )
);
const Comments = Schema.fromJsonString(
  Schema.Array(
    Schema.Array(
      Schema.Struct({
        body: Schema.optional(Schema.NullOr(Schema.String)),
      })
    )
  )
);
const Checks = Schema.fromJsonString(
  Schema.Struct({
    check_runs: Schema.Array(
      Schema.Struct({
        conclusion: Schema.NullOr(Schema.String),
        name: Schema.String,
        output: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              summary: Schema.optional(Schema.NullOr(Schema.String)),
            })
          )
        ),
      })
    ),
  })
);

const changedLabels = (remove: readonly string[], add: readonly string[]) => [
  ...remove.flatMap((label) => ["--remove-label", label]),
  ...add.flatMap((label) => ["--add-label", label]),
];

export const timestampAt = (millis: number) =>
  new Date(millis).toISOString().replace(/\.\d{3}Z$/u, "Z");
export const timestamp = Clock.currentTimeMillis.pipe(Effect.map(timestampAt));

const branchFor = (issue: string, profile: string) =>
  `factory/issue-${issue}/${profile}`;

export const makeLedger = (cmd: TickCommands, repo: string, labels: Labels) => {
  const gh = (args: readonly string[], fallback?: string) =>
    cmd.text("gh", args, fallback);
  const api = (path: string, query?: string, fallback?: string) =>
    gh(
      ["api", `repos/${repo}/${path}`, ...(query ? ["--jq", query] : [])],
      fallback
    );
  const edit = (
    issue: string,
    remove: readonly string[],
    add: readonly string[],
    fallback?: string
  ) =>
    gh(
      ["issue", "edit", issue, "-R", repo, ...changedLabels(remove, add)],
      fallback
    );
  const comment = (issue: string, body: string, fallback?: string) =>
    gh(["issue", "comment", issue, "-R", repo, "--body", body], fallback);
  const park = Effect.fnUntraced(function* park(issue: string, remove: string) {
    yield* gh(
      [
        "label",
        "create",
        labels.stuck,
        "-R",
        repo,
        "--color",
        "ededed",
        "--description",
        "factory: needs human review",
      ],
      ""
    );
    yield* edit(issue, [remove], [labels.failed, labels.stuck]);
  });
  const hasLabel = (issue: string, label: string) =>
    api(`issues/${issue}`, ".labels[].name", "").pipe(
      Effect.map((names) => names.split("\n").includes(label))
    );
  const cleanup = Effect.fnUntraced(function* cleanup(
    issue: string,
    code: number
  ) {
    if (yield* hasLabel(issue, labels.in_progress)) {
      yield* edit(issue, [labels.in_progress], [labels.failed], "");
      yield* comment(
        issue,
        `⚙️ Orchestrator tick died (exit ${code}) before finishing this run — labeled factory/failed. Relabel factory/queued to retry.`,
        ""
      );
      yield* Console.error(
        `[orch] crash cleanup: issue #${issue} → ${labels.failed}`
      );
    }
  });
  const reclaim = Effect.fnUntraced(function* reclaim(
    profile: string,
    staleHours: string
  ) {
    const issues = yield* api(
      `issues?labels=${labels.in_progress}&state=open&per_page=20`,
      ".[].number",
      ""
    );
    let reclaimed = 0;
    for (const issue of issues.split(/\s+/u).filter(Boolean)) {
      const prs = yield* cmd.raw("gh", [
        "pr",
        "list",
        "-R",
        repo,
        "--head",
        branchFor(issue, profile),
        "--state",
        "all",
        "--json",
        "number",
        "--jq",
        "length",
      ]);
      if (prs.exitCode !== 0) {
        yield* Console.error(
          `[orch] WARN reclaim: PR lookup failed for issue #${issue} — skipping this tick`
        );
        continue;
      }
      if (trimOutput(prs.stdout) !== "0") {
        yield* edit(issue, [labels.in_progress], [], "");
        continue;
      }
      const body = yield* api(
        `issues/${issue}/comments?per_page=100`,
        `[.[] | select(.body | contains("<!-- ${FactoryRunMarkerPrefix}"))] | last | .body // ""`,
        ""
      );
      const started =
        body.match(/factory:run:\d*:(?<started>[\dT:Z-]*)/u)?.groups?.started ??
        "";
      const millis = Date.parse(started);
      const now = yield* Clock.currentTimeMillis;
      const age =
        Number.isFinite(millis) && timestampAt(millis) === started
          ? Math.floor((now - millis) / 3_600_000)
          : 999;
      if (age >= Number(staleHours)) {
        yield* Console.log(
          `[orch] reclaiming stranded issue #${issue} (no PR, marker age ${age}h)`
        );
        yield* edit(issue, [labels.in_progress], [labels.queued]);
        yield* comment(
          issue,
          `♻️ Reclaimed: run stalled >${staleHours}h with no draft PR — back in the queue.`
        );
        reclaimed += 1;
      }
    }
    if (reclaimed !== 0) {
      yield* Console.log(`[orch] reclaimed ${reclaimed} stranded issue(s)`);
    }
  });
  const pick = Effect.fnUntraced(function* pick(pinned: string | undefined) {
    if (pinned) {
      if (yield* hasLabel(pinned, labels.queued)) {
        return pinned;
      }
      yield* Console.error(
        `[orch] FACTORY_ISSUE=${pinned} has no ${labels.queued} label — falling back to queue poll`
      );
    }
    return yield* api(
      `issues?labels=${labels.queued}&state=open&per_page=5`,
      'sort_by(.created_at) | .[0].number // ""',
      ""
    );
  });
  const existing = Effect.fnUntraced(function* existing(
    issue: string,
    branch: string
  ) {
    const raw = yield* gh([
      "pr",
      "list",
      "-R",
      repo,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "number,headRefOid",
    ]);
    const prs = yield* Schema.decodeUnknownEffect(Pulls)(raw).pipe(
      Effect.mapError(() => new TickFailure({ code: 1 }))
    );
    const [pr] = prs;
    if (!pr) {
      return { kind: "new" } as const;
    }
    const rawComments = yield* gh(
      [
        "api",
        "--paginate",
        "--slurp",
        `repos/${repo}/issues/${pr.number}/comments`,
      ],
      ""
    );
    const pages = yield* Schema.decodeUnknownEffect(Comments)(rawComments).pipe(
      Effect.orElseSucceed(() => [])
    );
    const sha = pages
      .flat()
      .flatMap(
        ({ body }) =>
          body?.match(/factory:medic:[0-9a-f]{40}:queued/gu)?.slice(-1) ?? []
      )
      .at(-1)
      ?.split(":")[2];
    if (!sha) {
      yield* Console.log(
        `[orch] branch ${branch} already has PR — skipping duplicate`
      );
      yield* edit(
        issue,
        [labels.queued, labels.in_progress],
        [labels.draft_pr]
      );
      return { kind: "skip" } as const;
    }
    if (sha !== pr.headRefOid) {
      yield* Console.log(
        `[orch] medic requeue is stale (pinned ${sha}, head ${pr.headRefOid}) — back to ${labels.draft_pr}`
      );
      yield* edit(issue, [labels.queued], [labels.draft_pr]);
      return { kind: "skip" } as const;
    }
    const rawChecks = yield* api(`commits/${sha}/check-runs`, undefined, "");
    if (classifyChecksJson(rawChecks) !== "red") {
      yield* Console.log(
        `[orch] PR #${pr.number} is not red (medic requeue) — back to ${labels.draft_pr}`
      );
      yield* edit(issue, [labels.queued], [labels.draft_pr]);
      return { kind: "skip" } as const;
    }
    yield* Console.log(
      `[orch] issue #${issue}: medic requeue on red PR #${pr.number} — repair run on ${branch}`
    );
    const checks = yield* Schema.decodeUnknownEffect(Checks)(rawChecks).pipe(
      Effect.map((data) =>
        data.check_runs.filter(({ conclusion }) =>
          /failure|timed_out|action_required|stale|cancelled/u.test(
            conclusion ?? ""
          )
        )
      ),
      Effect.orElseSucceed(() => [])
    );
    return {
      brief: {
        branch,
        failing_checks: checks.map(({ name }) => name).join(", "),
        failing_logs: checks
          .map(
            ({ name, output }) =>
              `-- ${name} --\n${[...(output?.summary ?? "no log captured")]
                .slice(0, 2000)
                .join("")}`
          )
          .join("\n\n"),
        head_sha: sha,
        pr: pr.number,
      },
      kind: "repair",
    } as const;
  });
  return {
    api,
    branchFor,
    cleanup,
    comment,
    edit,
    existing,
    gh,
    park,
    pick,
    reclaim,
    repo,
  };
};
export type Ledger = ReturnType<typeof makeLedger>;
export type Repair = Extract<
  Effect.Success<ReturnType<Ledger["existing"]>>,
  { kind: "repair" }
>["brief"];

export const makeMarker = (
  ledger: Ledger,
  input: Omit<Parameters<typeof factoryMarkerBody>[0], "status">
) => {
  let id = "";
  const body = (
    status: FactoryMarkerStatus,
    extraMarkdown: string,
    updatedAt = "",
    workerModel = input.workerModel ?? ""
  ) =>
    trimOutput(
      factoryMarkerBody({
        ...input,
        extraMarkdown,
        status,
        updatedAt,
        workerModel,
      })
    );
  const create = Effect.fnUntraced(function* create() {
    const url = yield* ledger.comment(
      String(input.issue),
      body("running", "_Worker dispatched — this comment updates live._")
    );
    yield* Console.log(`[orch] marker comment: ${url}`);
    id = url.split("issuecomment-").at(-1) ?? "";
  });
  const update = Effect.fnUntraced(function* update(
    status: FactoryMarkerStatus,
    detail: string,
    model?: string
  ) {
    if (id) {
      const at = yield* timestamp;
      yield* ledger.gh([
        "api",
        "-X",
        "PATCH",
        `repos/${ledger.repo}/issues/comments/${id}`,
        "-F",
        `body=${body(status, detail, at, model)}`,
      ]);
    }
  });
  return { create, update };
};
