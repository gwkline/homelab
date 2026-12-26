import type { TrainingData, TrainingRun } from "@homelab/api/training";

import type { H } from "./training-state.ts";
import { Table } from "./training-table.ts";
import { wordDiff } from "./word-diff.ts";
import type { DiffPart } from "./word-diff.ts";

type Available = Extract<TrainingData, { _tag: "available" }>;

const verdict = (better: "higher" | "lower", delta: number) => {
  if (delta === 0) {
    return "no change";
  }
  return delta > 0 === (better === "higher") ? "better" : "worse";
};

export const Scorecard = (h: H, serving: TrainingRun, candidate: TrainingRun) =>
  Table(
    h,
    "Eval scorecard",
    ["Metric", serving.version, candidate.version, "Change"],
    candidate.metrics.map(({ better, name, value }) => {
      const before = serving.metrics.find((item) => item.name === name)?.value;
      if (before === undefined) {
        return [name, "Not reported", String(value), "Not comparable"];
      }
      const delta = value - before;
      return [
        name,
        String(before),
        String(value),
        `${delta > 0 ? "+" : ""}${delta.toFixed(3)} · ${verdict(better, delta)}`,
      ];
    })
  );

const chart = { height: 160, width: 480 };

export const LossChart = (
  h: H,
  serving: TrainingRun,
  candidate: TrainingRun
) => {
  const all = [...serving.loss, ...candidate.loss];
  if (all.length === 0) {
    return h.p.children("No loss history was reported for these runs.");
  }
  const top = Math.max(...all.map((point) => point.validation));
  const last = Math.max(...all.map((point) => point.step));
  const line = (run: TrainingRun, className: string) =>
    h.path.class("training-line", className).attrs({
      d: `M${run.loss
        .map(
          ({ step, validation }) =>
            `${(step / last) * chart.width},${chart.height - (validation / top) * (chart.height - 8)}`
        )
        .join(" L")}`,
    });
  const lossAt = (run: TrainingRun, step: number) => {
    const point = run.loss.find((item) => item.step === step);
    return point ? `${point.train} / ${point.validation}` : "Not reported";
  };
  return h.div.class("training-loss").children(
    h.h2.children("Validation loss by step"),
    h.svg
      .attrs({
        "aria-label": `Validation loss, ${serving.version} against ${candidate.version}. Lower is better; values are in the table below.`,
        role: "img",
        viewBox: `0 0 ${chart.width} ${chart.height}`,
      })
      .class("training-chart")
      .children(
        line(serving, "training-line-serving"),
        line(candidate, "training-line-candidate")
      ),
    h.p
      .class("training-legend")
      .children(
        h.span.class("training-key-serving").children(serving.version),
        h.span.class("training-key-candidate").children(candidate.version)
      ),
    Table(
      h,
      "Loss (train / validation)",
      ["Step", serving.version, candidate.version],
      [...new Set(all.map((point) => point.step))]
        .toSorted((a, b) => a - b)
        .map((step) => [
          String(step),
          lossAt(serving, step),
          lossAt(candidate, step),
        ])
    )
  );
};

const Parts = (h: H, parts: readonly DiffPart[], tag: "del" | "ins") =>
  h.p
    .class("training-output")
    .children(
      parts.map((part) =>
        part.changed ? h[tag].children(part.text) : h.span.children(part.text)
      )
    );

export const Diffs = (
  h: H,
  data: Available,
  serving: TrainingRun,
  candidate: TrainingRun
) => {
  const outputs = (id: string) =>
    data.samples.filter((sample) => sample.runId === id);
  const pairs = outputs(serving.id).flatMap((before) => {
    const after = outputs(candidate.id).find((item) => item.id === before.id);
    return after ? [{ after, before }] : [];
  });
  return h.section.attrs({ "aria-labelledby": "training-diffs" }).children(
    h.h2.attrs({ id: "training-diffs" }).children("Output differences"),
    pairs.length === 0
      ? h.p.children("No shared eval examples for these two runs.")
      : pairs.map(({ after, before }) => {
          const diff = wordDiff(before.output, after.output);
          return h.article
            .key(before.id)
            .class("training-sample")
            .children(
              h.h3.children(before.input),
              h.div
                .class("training-columns")
                .children(
                  h.div.children(
                    h.h4.children(serving.version),
                    Parts(h, diff.before, "del")
                  ),
                  h.div.children(
                    h.h4.children(candidate.version),
                    Parts(h, diff.after, "ins")
                  )
                )
            );
        })
  );
};
