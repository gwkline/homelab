import { homedir } from "node:os";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Predicate } from "effect";
import { CliOutput, Command, Flag } from "effect/cli";

import {
  field,
  formatFloat,
  isJsonObject,
  metric,
  readReportJson,
  writeReport,
} from "./report-data.ts";
import { ReportError } from "./report-error.ts";

const CHANNELS = ["text", "email", "blog"];
const DEFAULT_BARS = [
  ["text", 4.5],
  ["email", 3.5],
  ["blog", 3.5],
] as const;

const parseBars = (overrides: string) => {
  const bars = new Map<string, number | null>(DEFAULT_BARS);
  for (const override of overrides ? overrides.split(",") : []) {
    const sep = override.indexOf(":");
    const key = override.slice(0, sep);
    const value = override.slice(sep + 1);
    if (sep === -1) {
      throw new Error("Expected a colon");
    }
    if (value === "none") {
      bars.set(key, null);
      continue;
    }
    const normalized = value.trim().replaceAll(/(?<=\d)_(?=\d)/gu, "");
    if (
      !/^[+-]?(?:\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|inf(?:inity)?|nan)$/iu.test(
        normalized
      )
    ) {
      throw new Error("Expected a float or none");
    }
    bars.set(key, Number(normalized.replace(/inf(?:inity)?$/iu, "Infinity")));
  }
  return bars;
};

const generationHygiene = (generations: unknown) => {
  if (generations === undefined) {
    return [];
  }
  const candidates = field(generations, "ft");
  const base = field(generations, "base");
  if (
    !isJsonObject(generations) ||
    (base !== undefined && !Array.isArray(base)) ||
    (candidates !== undefined && !Array.isArray(candidates))
  ) {
    throw new Error("Expected generation arrays");
  }
  const ft: unknown[] = candidates ?? [];
  let prefixes = 0;
  let loops = 0;
  for (const candidate of ft) {
    if (!isJsonObject(candidate)) {
      throw new Error("Expected generation object");
    }
    const raw = field(candidate, "gen");
    const text = Predicate.isString(raw)
      ? raw.replaceAll(
          // oxlint-disable-next-line no-control-regex -- Python's str.strip includes ASCII separators.
          /^[\p{White_Space}\u001C-\u001F]+|[\p{White_Space}\u001C-\u001F]+$/gu,
          ""
        )
      : "";
    if (raw && !Predicate.isString(raw) && metric(raw)?.number !== 0) {
      throw new Error("Expected generation text");
    }
    if (text.startsWith("+")) {
      prefixes += 1;
    }
    if (/\+1000|\+1{10,}/u.test(text)) {
      loops += 1;
    }
  }
  return [
    `**Generation hygiene (ft):** ${ft.length} generations — ${prefixes} start with a '+' artifact prefix, ${loops} degenerate '+1000…' loops. ${prefixes === 0 && loops === 0 ? "PASS" : "FAIL"} (#521).`,
    "",
  ];
};

const metadata = (results: unknown, key: string) => {
  const value = field(results, key);
  return Predicate.isString(value) ? value : "None";
};

const perplexityRow = (
  name: string,
  current: unknown,
  previous: unknown,
  base: unknown,
  verdicts: boolean[]
) => {
  const b = metric(field(base, "perplexity", "base", name));
  const o = metric(field(previous, "perplexity", "ft", name));
  const n = metric(field(current, "perplexity", "ft", name));
  let delta = "-";
  if (o && n) {
    if (n.number < o.number) {
      delta = "better";
    } else {
      delta = n.number > o.number ? "worse" : "equal";
    }
    verdicts.push(n.number <= o.number);
  }
  return `| ${name} | ${b?.text ?? "None"} | ${o?.text ?? "None"} | ${n?.text ?? "None"} | ${delta} |`;
};

const renderScorecard = (
  tag: string,
  baseline: string,
  current: unknown,
  previous: unknown,
  base: unknown,
  bars: Map<string, number | null>
) => {
  if (!isJsonObject(current)) {
    throw new Error("Expected results object");
  }
  const channels = CHANNELS.flatMap((name) => {
    const score = metric(field(current, "judge", "ft", name));
    return score ? [{ name, score }] : [];
  });
  const verdicts: boolean[] = [];
  const lines = [
    `# gavin-voice scorecard — ${tag} vs ${baseline}`,
    "",
    `adapter (new): \`${metadata(current, "adapter")}\``,
    `timestamp: ${metadata(current, "timestamp")}`,
    "",
    "## Judge (1-5, glm-5.3, higher = more like Gavin)",
    "",
    "| channel | base | v1 ft | v2 ft | bar | verdict |",
    "|---|---|---|---|---|---|",
  ];
  for (const { name, score } of channels) {
    const b = metric(field(base, "judge", "base", name));
    const o = metric(field(previous, "judge", "ft", name));
    const bar = bars.get(name) ?? null;
    const ok = bar === null || score.number >= bar;
    verdicts.push(ok);
    let mark = ok ? "PASS" : "MISS";
    if (bar === null) {
      mark = "n/a";
    }
    lines.push(
      `| ${name} | ${b?.text ?? "-"} | ${o?.text ?? "-"} | ${score.text} | ${bar === null ? "none" : formatFloat(bar)} | ${mark} |`
    );
  }
  lines.push(
    "",
    "## Perplexity on held-out real text (lower = closer)",
    "",
    "| channel | base | v1 ft | v2 ft | v2 vs v1 |",
    "|---|---|---|---|---|"
  );
  for (const name of [...channels.map((channel) => channel.name), "overall"]) {
    lines.push(perplexityRow(name, current, previous, base, verdicts));
  }
  lines.push(
    "",
    "## Length/format (avg chars vs real)",
    "",
    "| channel | real | base | v1 ft | v2 ft |",
    "|---|---|---|---|---|"
  );
  for (const { name } of channels) {
    const avg = (results: unknown, pass: string) =>
      metric(field(results, "length_format", name, pass, "avg_chars"))?.text ??
      "None";
    lines.push(
      `| ${name} | ${avg(current, "real")} | ${avg(base, "base")} | ${avg(previous, "ft")} | ${avg(current, "ft")} |`
    );
  }
  const passed = verdicts.filter(Boolean).length;
  const barText = Array.from(bars, ([name, bar]) =>
    bar === null ? [] : [`${name} judge >= ${formatFloat(bar)}`]
  )
    .flat()
    .join(", ");
  lines.push(
    "",
    `**Acceptance bar:** ${passed === verdicts.length ? "MET" : "NOT MET"} (${passed}/${verdicts.length} criteria passed; bar = ${barText}; per-channel ppl no worse than ${baseline}).`,
    ""
  );
  return lines;
};

const LONG_OPTIONS = ["--bars", "--base-tag", "--baseline", "--help", "--tag"];

const expandLongOptions = Effect.fnUntraced(function* expandLongOptions(
  args: readonly string[]
) {
  const expanded: string[] = [];
  for (const [index, arg] of args.entries()) {
    if (arg === "--") {
      expanded.push(...args.slice(index));
      break;
    }
    const equal = arg.indexOf("=");
    const name = equal === -1 ? arg : arg.slice(0, equal);
    if (!name.startsWith("--") || LONG_OPTIONS.includes(name)) {
      expanded.push(arg);
      continue;
    }
    const matches = LONG_OPTIONS.filter((option) => option.startsWith(name));
    if (matches.length > 1) {
      return yield* new ReportError({
        message: `Ambiguous option: ${name} could match ${matches.join(", ")}`,
        status: 2,
      });
    }
    const [match] = matches;
    expanded.push(match ? match + (equal === -1 ? "" : arg.slice(equal)) : arg);
  }
  return expanded;
});

const lastValue = (fallback: string) => (values: readonly string[]) =>
  values.at(-1) ?? fallback;

const command = Command.make(
  "scorecard",
  {
    bars: Flag.String("bars").pipe(
      Flag.withDescription(
        "Judge overrides as ch:bar[,ch:bar ...]; ch:none is info-only"
      ),
      Flag.atLeast(0),
      Flag.map(lastValue(""))
    ),
    baseTag: Flag.String("base-tag").pipe(
      Flag.withDescription(
        "Results tag holding the base-model pass (default: --tag)"
      ),
      Flag.atLeast(0),
      Flag.map(lastValue(""))
    ),
    baseline: Flag.String("baseline").pipe(
      Flag.atLeast(0),
      Flag.map(lastValue("v1"))
    ),
    tag: Flag.String("tag").pipe(Flag.atLeast(0), Flag.map(lastValue("v2"))),
  },
  Effect.fnUntraced(function* scorecard({ tag, baseline, baseTag, bars }) {
    const local =
      process.env.GAVIN_VOICE_LOCAL ??
      path.join(homedir(), "git-dev", "gavin-voice-local");
    const resultsDir = (run: string) => `${local}/evals/results-${run}`;
    const dir = resultsDir(tag);
    const current = yield* readReportJson(`${dir}/results.json`);
    const previous = yield* readReportJson(
      `${resultsDir(baseline)}/results.json`
    );
    const judgeBars = yield* Effect.try({
      catch: () =>
        new ReportError({
          message: "Invalid --bars: expected ch:bar[,ch:bar ...] or ch:none",
        }),
      try: () => parseBars(bars),
    });
    const base = baseTag
      ? yield* readReportJson(`${resultsDir(baseTag)}/results.json`)
      : current;
    const lines = yield* Effect.try({
      catch: () => new ReportError({ message: "Invalid scorecard aggregates" }),
      try: () =>
        renderScorecard(tag, baseline, current, previous, base, judgeBars),
    });
    const generationsPath = `${dir}/generations.json`;
    const generations = yield* readReportJson(generationsPath, true);
    const hygiene = yield* Effect.try({
      catch: () =>
        new ReportError({
          message: `Invalid generation data in ${generationsPath}`,
        }),
      try: () => generationHygiene(generations),
    });
    const body = [...lines, ...hygiene].join("\n");
    const output = `${dir}/scorecard.md`;
    yield* writeReport(output, body);
    yield* Console.log(body);
    yield* Console.log(`\nwrote ${output}`);
  })
);

const run = expandLongOptions(process.argv.slice(2)).pipe(
  Effect.tapError((failure) => Console.error(failure.message)),
  Effect.flatMap(Command.runWith(command, { version: "0.1.0" }))
);

NodeRuntime.runMain(
  run.pipe(
    Effect.provideService(CliOutput.Presenter, {
      present: (event) => {
        if (event._tag === "InvalidInvocation") {
          const formatter = CliOutput.defaultFormatter({ colors: false });
          return Console.error(formatter.formatErrors(event.errors));
        }
        return CliOutput.defaultPresenter.present(event);
      },
    }),
    Effect.mapError((failure) =>
      failure._tag === "ShowHelp"
        ? new ReportError({ message: "Invalid scorecard arguments", status: 2 })
        : failure
    ),
    Effect.tapError((failure) =>
      failure._tag === "ReportError" && failure.status !== 2
        ? Console.error(failure.message)
        : Effect.void
    ),
    Effect.provide(NodeServices.layer)
  ),
  { disableErrorReporting: true }
);
