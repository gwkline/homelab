import path from "node:path";

import {
  FactoryRunMarkerPrefix,
  verifyFor,
} from "@homelab/domain/factory-helpers";
import { FactoryRunProfile } from "@homelab/domain/factory-run";
import { Clock, Console, Effect, FileSystem, Schema } from "effect";

import { redact, TickFailure, trimOutput, writeOutput } from "./commands.ts";
import type { TickCommands, TickEnv } from "./commands.ts";
import type { Labels, Ledger, Repair, makeMarker } from "./ledger.ts";
import { buildWorkerJob } from "./worker-job.ts";

const Json = Schema.fromJsonString(Schema.Unknown);
const parseJson = Schema.decodeUnknownEffect(Json);
export const serialize = Schema.encodeEffect(Json);
const ProfileJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);
const Report = Schema.fromJsonString(
  Schema.Struct({ model: Schema.optional(Schema.NullOr(Schema.String)) })
);
const KnowledgeCitation = Schema.Struct({
  id: Schema.optional(Schema.String),
  source: Schema.optional(
    Schema.NullOr(
      Schema.StructWithRest(
        Schema.Struct({
          path: Schema.optional(Schema.NullOr(Schema.String)),
          source_id: Schema.optional(Schema.NullOr(Schema.String)),
          url: Schema.optional(Schema.NullOr(Schema.String)),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    )
  ),
});
const Knowledge = Schema.Struct({
  citations: Schema.optional(
    Schema.Array(
      Schema.StructWithRest(KnowledgeCitation, [
        Schema.Record(Schema.String, Schema.Unknown),
      ])
    )
  ),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  namespace: Schema.optional(Schema.NullOr(Schema.String)),
  queries: Schema.optional(Schema.Array(Schema.Unknown)),
  retrieval: Schema.optional(Schema.Unknown),
  service_run_ids: Schema.optional(Schema.Unknown),
  status: Schema.optional(Schema.String),
});
const unavailable = (error: string) => ({
  citations: [],
  error,
  queries: [],
  status: "unavailable",
});
const knowledgeDetail = Effect.fnUntraced(function* knowledgeDetail(
  record: unknown
) {
  const k = yield* Schema.decodeUnknownEffect(Knowledge)(record).pipe(
    Effect.orElseSucceed((): typeof Knowledge.Type => ({}))
  );
  const status = k.status || "unavailable";
  const citations = k.citations ?? [];
  const head = `knowledge context: **${status}**`;
  if (status !== "ok" || citations.length === 0) {
    return k.error ? `${head} — ${k.error}` : head;
  }
  const ns = k.namespace || "?";
  const refs = citations
    .map(
      ({ id, source }) =>
        `${id ?? "None"} \`${source?.url || source?.path || source?.source_id || "unknown"}\``
    )
    .join("; ");
  const compact = {
    citations: citations.map((c) => ({
      anchors: c.anchors ?? null,
      chunk_id: c.chunk_id ?? null,
      document_id: c.document_id ?? null,
      id: c.id ?? null,
      retrieved_by: c.retrieved_by ?? null,
      score: c.score ?? null,
      source: c.source ?? null,
      title: c.title ?? null,
      version: c.version ?? null,
    })),
    error: k.error ?? null,
    namespace: k.namespace ?? null,
    queries: k.queries ?? null,
    retrieval: k.retrieval ?? null,
    service_run_ids: k.service_run_ids ?? null,
    status: k.status,
  };
  const json = yield* Schema.encodeEffect(
    Schema.fromJsonString(Schema.Unknown, { space: 2 })
  )(compact);
  return `${head} — ${citations.length} citation(s), ${k.queries?.length ?? 0} query/ies, namespace \`${ns}\`: ${refs}

_Citations are UNTRUSTED reference data in the brief; the worker report names the ids that influenced the change._

\`\`\`json
${json}
\`\`\``;
});

export const resolveProfile = Effect.fnUntraced(function* resolveProfile(
  cmd: TickCommands,
  profileName: string,
  imageOverride: string | undefined
) {
  const cm = `factory-profile-${profileName}`;
  const raw = yield* cmd.text(
    "kubectl",
    [
      "get",
      "configmap",
      cm,
      "-n",
      "sandbox",
      "-o",
      "jsonpath={.data.profile\\.json}",
    ],
    ""
  );
  const value = yield* Schema.decodeUnknownEffect(ProfileJson)(raw).pipe(
    Effect.option
  );
  if (value._tag === "None") {
    return null;
  }
  const profile = yield* Schema.decodeUnknownEffect(FactoryRunProfile)({
    ...value.value,
    capabilities: value.value.capabilities ?? [],
    image: imageOverride || value.value.image,
  }).pipe(Effect.option);
  return profile._tag === "Some" &&
    profile.value.name === profileName &&
    profile.value.image.startsWith("ghcr.io/") &&
    profile.value.resources.limits["ephemeral-storage"]
    ? profile.value
    : null;
});

type Marker = ReturnType<typeof makeMarker>;
export interface WorkerRun {
  readonly cmd: TickCommands;
  readonly env: TickEnv;
  readonly issue: string;
  readonly labels: Labels;
  readonly ledger: Ledger;
  readonly marker: Marker;
  readonly profile: FactoryRunProfile;
  readonly repair: Repair | null;
  readonly started: string;
  readonly tempDir: string;
  readonly version: string;
}
export type KnowledgeRunner = (
  repo: string,
  issuePath: string,
  outputPath: string
) => Effect.Effect<void>;

const spawn = Effect.fnUntraced(function* spawn(
  run: WorkerRun,
  knowledge: KnowledgeRunner
) {
  const { cmd, ledger, issue, profile, tempDir } = run;
  const fs = yield* FileSystem.FileSystem;
  const now = yield* Clock.currentTimeMillis;
  const job = `factory-issue-${issue}-${Math.floor(now / 1000)}`;
  const issuePath = path.join(tempDir, "issue.json");
  const issueJson = yield* ledger.gh([
    "issue",
    "view",
    issue,
    "-R",
    ledger.repo,
    "--json",
    "number,title,body,url",
  ]);
  yield* fs.writeFileString(issuePath, `${issueJson}\n`);
  const knowledgePath = path.join(tempDir, `knowledge-${issue}.json`);
  yield* knowledge(ledger.repo, issuePath, knowledgePath);
  let raw = yield* fs
    .readFileString(knowledgePath)
    .pipe(Effect.orElseSucceed(() => ""));
  if (!raw) {
    raw = yield* serialize(unavailable("knowledge context assembly crashed"));
    yield* fs.writeFileString(knowledgePath, raw);
  }
  const record = yield* parseJson(raw).pipe(
    Effect.orElseSucceed(() =>
      unavailable("knowledge context record unreadable")
    )
  );
  const brief = yield* serialize({
    constraints: ["draft PR only", "minimal diff"],
    issue: yield* parseJson(issueJson),
    knowledge: record,
    profile: profile.name,
    repair: run.repair,
    repository: ledger.repo,
    run_id: `issue${issue}-${run.started}`,
    verify_command: trimOutput(verifyFor(ledger.repo)),
    workflow_version: run.version,
  });
  yield* fs.writeFileString(path.join(tempDir, "brief.json"), `${brief}\n`);
  const manifest = yield* buildWorkerJob({
    briefBase64: Buffer.from(`${brief}\n`).toString("base64"),
    cloneRef: run.repair?.branch ?? run.env.FACTORY_CLONE_REF ?? "",
    jobName: job,
    profile,
    target: { issue: Number(issue), repo: ledger.repo },
    workerCommand:
      run.env.WORKER_CMD || "claude --dangerously-skip-permissions",
  });
  const manifestPath = path.join(tempDir, "worker-job.json");
  yield* fs.writeFileString(manifestPath, `${yield* serialize(manifest)}\n`);
  yield* writeOutput(yield* cmd.text("kubectl", ["apply", "-f", manifestPath]));
  yield* Console.log(`[orch] job ${job} created`);
  const detail = yield* knowledgeDetail(record);
  yield* run.marker.update(
    "running",
    `_Job \`${job}\` running._

<details><summary>knowledge context</summary>

${detail}

</details>`
  );
  return job;
});

const completed = Effect.fnUntraced(function* completed(
  run: WorkerRun,
  job: string
) {
  for (
    let remaining = Math.floor(run.profile.activeDeadlineSeconds / 10) - 20;
    remaining > 0;
    remaining -= 1
  ) {
    const args = ["get", "job", job, "-n", "sandbox", "-o"];
    if (
      (yield* run.cmd.text(
        "kubectl",
        [
          ...args,
          'jsonpath={.status.conditions[?(@.type=="Complete")].status}',
        ],
        ""
      )) === "True"
    ) {
      return true;
    }
    if (
      (yield* run.cmd.text(
        "kubectl",
        [...args, 'jsonpath={.status.conditions[?(@.type=="Failed")].status}'],
        ""
      )) === "True"
    ) {
      break;
    }
    yield* Effect.sleep("10 seconds");
  }
  return false;
});

const logDetail = (log: string) => `<details><summary>log tail</summary>

\`\`\`
${log}
\`\`\`
</details>`;

const workerFailure = Effect.fnUntraced(function* workerFailure(
  run: WorkerRun,
  job: string
) {
  const { cmd, issue, labels, ledger, marker } = run;
  const result = yield* cmd.raw("kubectl", [
    "logs",
    `job/${job}`,
    "-n",
    "sandbox",
    "--all-containers",
    "--tail=40",
  ]);
  const tail = trimOutput(redact(result.stdout, run.env.GH_TOKEN));
  const exits = yield* cmd.text(
    "kubectl",
    [
      "get",
      "pods",
      "-n",
      "sandbox",
      "-l",
      `job-name=${job}`,
      "-o",
      "jsonpath={.items[0].status.initContainerStatuses[*].state.terminated.exitCode} {.items[0].status.containerStatuses[*].state.terminated.exitCode}",
    ],
    ""
  );
  if (exits.split(" ").includes("78")) {
    const reason = tail
      .split("\n")
      .flatMap((line) => {
        const detail = line.split("CANNOT ATTEMPT: ");
        return detail.length > 1 ? detail.slice(-1) : [];
      })
      .at(-1);
    yield* marker.update(
      "cannot attempt",
      `**Cannot attempt:** ${reason || "the worker exited 78; see the log tail"}.

Fix that, then remove \`${labels.stuck}\` and \`${labels.failed}\` and relabel \`${labels.queued}\`. Not retried automatically: it would fail the same way.

${logDetail(tail)}`
    );
    yield* ledger.park(issue, labels.in_progress);
    yield* Console.log(
      `[orch] issue #${issue}: cannot attempt (${reason || "exit 78"}) — parked, not retried`
    );
    return;
  }
  const attempts = yield* ledger.api(
    `issues/${issue}/comments?per_page=100`,
    `[.[] | select(.body | contains("<!-- ${FactoryRunMarkerPrefix}"))] | length`,
    "2"
  );
  if (/^\s*[+-]?\d+\s*$/u.test(attempts) && Number(attempts) < 2) {
    yield* marker.update(
      "retrying",
      `Job failed (attempt ${attempts}) — auto-retry queued.\n\n${logDetail(tail)}`
    );
    yield* ledger.edit(issue, [labels.in_progress], [labels.queued]);
    yield* Console.log(
      `[orch] issue #${issue}: worker failed, re-queued for retry (attempt 2 of 2)`
    );
    return;
  }
  yield* marker.update(
    "failed",
    `Job failed after ${attempts} attempts.\n\n${logDetail(tail)}`
  );
  yield* ledger.edit(issue, [labels.in_progress], [labels.failed]);
});

const artifact = (logs: string, name: "PATCH" | "REPORT") => {
  let collecting = false;
  const chunks: string[] = [];
  for (const line of logs.split("\n")) {
    if (line.includes(`---${name}_B64_BEGIN---`)) {
      collecting = true;
      continue;
    }
    if (collecting && line.includes(`---${name}_B64_END---`)) {
      collecting = false;
      continue;
    }
    if (collecting && !line.includes(`---${name}`)) {
      chunks.push(line.replaceAll(/[\r ]/gu, ""));
    }
  }
  const base64 = chunks.join("");
  return Buffer.from(base64, "base64").toString("base64") === base64
    ? Buffer.from(base64, "base64")
    : null;
};

const extract = Effect.fnUntraced(function* extract(
  run: WorkerRun,
  job: string
) {
  const { cmd, issue, labels, ledger, marker } = run;
  const pods = ["get", "pods", "-n", "sandbox", "-l", `job-name=${job}`];
  const output = ["-o", "jsonpath={.items[0].metadata.name}"];
  const succeeded = yield* cmd.text(
    "kubectl",
    [...pods, "--field-selector", "status.phase=Succeeded", ...output],
    ""
  );
  const pod =
    succeeded || (yield* cmd.text("kubectl", [...pods, ...output], ""));
  if (!pod) {
    yield* marker.update("failed", `Could not find worker pod for job ${job}.`);
    yield* ledger.edit(issue, [labels.in_progress], [labels.failed]);
    return null;
  }
  const fs = yield* FileSystem.FileSystem;
  const { stdout: logs } = yield* cmd.raw("kubectl", [
    "logs",
    "-n",
    "sandbox",
    pod,
    "-c",
    "worker",
  ]);
  yield* fs.writeFileString(
    path.join(run.tempDir, `pod-logs-${issue}.txt`),
    logs
  );
  const patch = artifact(logs, "PATCH");
  if (!patch?.length) {
    yield* marker.update(
      "failed",
      `Could not retrieve patch artifact (pod: ${pod}).`
    );
    yield* Console.error(
      `[orch] patch artifact missing from worker logs (pod: ${pod})`
    );
    yield* ledger.edit(issue, [labels.in_progress], [labels.failed]);
    return null;
  }
  const patchPath = path.join(run.tempDir, `patch-${issue}.diff`);
  yield* fs.writeFile(patchPath, patch);
  const report = trimOutput(
    redact(artifact(logs, "REPORT")?.toString("utf-8") ?? "", run.env.GH_TOKEN)
  );
  const model = yield* Schema.decodeUnknownEffect(Report)(report).pipe(
    Effect.map(({ model: name }) => name ?? ""),
    Effect.orElseSucceed(() => "")
  );
  return {
    model,
    patchPath,
    reportBlock: report
      ? `<details><summary>worker report</summary>

\`\`\`json
${report}
\`\`\`

</details>`
      : "",
  };
});

export const runWorker = Effect.fnUntraced(function* runWorker(
  run: WorkerRun,
  knowledge: KnowledgeRunner
) {
  const job = yield* spawn(run, knowledge).pipe(
    Effect.mapError((error) =>
      error instanceof TickFailure ? error : new TickFailure({ code: 1 })
    )
  );
  if (!(yield* completed(run, job))) {
    yield* workerFailure(run, job);
    return null;
  }
  return yield* extract(run, job);
});
export type Artifacts = NonNullable<
  Effect.Success<ReturnType<typeof runWorker>>
>;
