import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Option, Schema, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  field,
  isJsonObject,
  metric,
  readReportJson,
  writeReport,
} from "./report-data.ts";
import { ReportError } from "./report-error.ts";

const CHANNELS = ["email", "text", "blog"];
const BASELINE_FILE = /^baseline-(?<tag>.+)\.json$/u;

const baselineTag = (file: string, data: unknown) => {
  const tag = field(data, "tag");
  return typeof tag === "string"
    ? tag
    : (BASELINE_FILE.exec(path.basename(file))?.groups?.tag ??
        path.basename(file));
};

const loadBaseline = Effect.fnUntraced(function* loadBaseline(file: string) {
  const data = yield* readReportJson(file);
  if (!isJsonObject(data) || Array.isArray(data)) {
    return yield* new ReportError({
      message: `Expected baseline object in ${file}`,
    });
  }
  return { data, tag: baselineTag(file, data) };
});

const latestBaseline = Effect.fnUntraced(function* latestBaseline(
  dir: string,
  currentFile: string,
  currentTag: string
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory(dir).pipe(
    Effect.mapError(
      (error) =>
        new ReportError({
          message: `Cannot read ${dir}: ${error.reason._tag}`,
        })
    )
  );
  const candidates = [];
  for (const name of entries) {
    if (
      !BASELINE_FILE.test(name) ||
      name.endsWith("-secondary.json") ||
      name === `baseline-${currentTag}.json`
    ) {
      continue;
    }
    const file = path.resolve(dir, name);
    if (file === path.resolve(currentFile)) {
      continue;
    }
    const candidate = yield* loadBaseline(file);
    if (candidate.tag !== currentTag) {
      const timestamp = field(candidate.data, "timestamp");
      const date =
        typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
      candidates.push({
        candidate,
        date: Number.isNaN(date) ? -Infinity : date,
        name,
      });
    }
  }
  candidates.sort((a, b) => b.date - a.date || b.name.localeCompare(a.name));
  return candidates[0]?.candidate;
});

interface Baseline {
  readonly data: unknown;
  readonly tag: string;
}

const renderSummary = (
  current: Baseline,
  previous: Baseline | undefined,
  judgeThreshold: number,
  pplThreshold: number
) => {
  const regressions: string[] = [];
  const missingJudge: string[] = [];
  let hasJudge = false;
  let compared = 0;
  const row = (kind: "judge" | "perplexity", channel: string) => {
    const score = (data: unknown) => {
      const raw = field(data, kind, "ft", channel);
      const value = metric(raw);
      return kind === "judge" &&
        (typeof raw === "boolean" || !Number.isFinite(value?.number))
        ? undefined
        : value;
    };
    const before = score(previous?.data);
    const after = score(current.data);
    if (kind === "judge") {
      hasJudge ||= after !== undefined;
      if (before && !after) {
        missingJudge.push(channel);
      }
    }
    let change = "—";
    if (before && after) {
      compared += 1;
      const delta = after.number - before.number;
      change = `${delta < 0 ? "-" : "+"}${Math.abs(delta).toFixed(4)}`;
      if (
        kind === "judge"
          ? after.number < before.number - judgeThreshold
          : after.number > before.number + pplThreshold
      ) {
        regressions.push(`${kind} / ${channel} (${change})`);
      }
    }
    return `| ${kind} | ${channel} | ${before?.text ?? "—"} | ${after?.text ?? "—"} | ${change} |`;
  };
  const judgeRows = CHANNELS.map((channel) => row("judge", channel));
  const pplRows = [...CHANNELS, "overall"].map((channel) =>
    row("perplexity", channel)
  );
  const missing = hasJudge ? missingJudge : CHANNELS;
  const verdict: string[] = [];
  if (missing.length > 0) {
    verdict.push(
      `**INCOMPLETE:** missing judge scores for ${missing.join(", ")}`
    );
  }
  if (regressions.length > 0) {
    verdict.push("**REGRESSION**", ...regressions.map((item) => `- ${item}`));
  } else if (missing.length === 0) {
    verdict.push(compared > 0 ? "No regressions" : "No comparable metrics");
  }
  return [
    `# gavin-voice eval — ${current.tag} vs ${previous?.tag ?? "no prior baseline"}`,
    "",
    "| Metric | Channel | Prior | Current | Delta |",
    "|---|---|---:|---:|---:|",
    ...judgeRows,
    ...pplRows,
    "",
    ...verdict,
  ].join("\n");
};

const encodeBriefing = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ text: Schema.String }))
);

const postBriefing = (url: string, summary: string) =>
  Effect.tryPromise({
    catch: () =>
      new ReportError({ message: "Briefing webhook request failed" }),
    try: (signal) =>
      fetch(url, {
        body: encodeBriefing({ text: summary }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
        signal,
      }),
  }).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? Effect.void
        : Effect.fail(
            new ReportError({
              message: `Briefing webhook returned HTTP ${response.status}`,
            })
          )
    )
  );

const runBriefing = Effect.fnUntraced(function* runBriefing(
  command: string,
  summary: string
) {
  const spawner = yield* ChildProcessSpawner;
  const status = yield* spawner
    .exitCode(
      ChildProcess.make("sh", ["-c", command], {
        stderr: "inherit",
        stdin: Stream.encodeText(Stream.make(summary)),
      })
    )
    .pipe(
      Effect.mapError(
        () => new ReportError({ message: "Could not run briefing command" })
      )
    );
  if (status !== 0) {
    return yield* new ReportError({
      message: `Briefing command exited with status ${status}`,
    });
  }
});

const command = Command.make(
  "eval-diff",
  {
    baseline: Flag.optional(Flag.String("baseline")),
    current: Flag.optional(Flag.String("current")),
    judgeThreshold: Flag.String("judge-threshold").pipe(
      Flag.withDefault("0.1")
    ),
    out: Flag.optional(Flag.String("out")),
    pplThreshold: Flag.String("ppl-threshold").pipe(Flag.withDefault("0.05")),
    resultsDir: Flag.String("results-dir").pipe(
      Flag.withDefault(path.resolve(import.meta.dirname, "../evals/results"))
    ),
    tag: Flag.optional(Flag.String("tag")),
  },
  Effect.fnUntraced(function* evalDiff(options) {
    const tag = Option.getOrUndefined(options.tag);
    const current = Option.getOrUndefined(options.current);
    if (!tag && !current) {
      return yield* new ReportError({ message: "Specify --tag or --current" });
    }
    const judgeThreshold = Number(options.judgeThreshold.trim() || Number.NaN);
    const pplThreshold = Number(options.pplThreshold.trim() || Number.NaN);
    if (
      [judgeThreshold, pplThreshold].some(
        (value) => !Number.isFinite(value) || value < 0
      )
    ) {
      return yield* new ReportError({
        message: "Expected finite, non-negative regression thresholds",
      });
    }
    const file =
      current ?? path.join(options.resultsDir, `baseline-${tag}.json`);
    const candidate = yield* loadBaseline(file);
    const baseline = Option.getOrUndefined(options.baseline);
    const previous = baseline
      ? yield* loadBaseline(baseline)
      : yield* latestBaseline(options.resultsDir, file, candidate.tag);
    const summary = yield* Effect.try({
      catch: () => new ReportError({ message: "Invalid baseline aggregates" }),
      try: () =>
        renderSummary(candidate, previous, judgeThreshold, pplThreshold),
    });
    const out = Option.getOrUndefined(options.out);
    yield* Console.log(summary);
    if (out) {
      yield* writeReport(out, `${summary}\n`);
    }
    const webhook = process.env.GAVIN_VOICE_BRIEFING_WEBHOOK_URL;
    const briefing = process.env.GAVIN_VOICE_BRIEFING_CMD;
    yield* Effect.all(
      [
        webhook ? postBriefing(webhook, `${summary}\n`) : Effect.void,
        briefing ? runBriefing(briefing, `${summary}\n`) : Effect.void,
      ],
      { concurrency: "unbounded" }
    );
  })
);

NodeRuntime.runMain(
  Command.run(command, { version: "0.1.0" }).pipe(
    Effect.tapError((failure) =>
      failure._tag === "ReportError"
        ? Console.error(failure.message)
        : Effect.void
    ),
    Effect.provide(NodeServices.layer)
  ),
  { disableErrorReporting: true }
);
