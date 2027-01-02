import type {
  ModelRelease,
  ReleaseChange,
  TrainingData,
  TrainingRun,
} from "@homelab/api/training";
import { Button } from "@homelab/design/Button";
import { StatusBadge } from "@homelab/design/Status";

import { localTimestamp } from "../data/time.ts";
import {
  AggregateComparison,
  Diffs,
  LossChart,
  Scorecard,
} from "./training-compare.ts";
import { Choice, modelNames } from "./training-fields.ts";
import { Messages } from "./training-state.ts";
import type { H, State } from "./training-state.ts";
import { Table } from "./training-table.ts";

type Available = Extract<TrainingData, { _tag: "available" }>;
interface ReleaseControls {
  readonly allowed: boolean;
  readonly stale: boolean;
}

const gateBadges = {
  failed: ["warn", "Failed eval gate"],
  passed: ["ok", "Passed eval gate"],
  pending: ["neutral", "Eval pending"],
} as const;

const comparison = (data: Available, model: State) => {
  const release = data.releases.find((item) => item.model === model.model);
  const runs = data.runs.filter((run) => run.model === model.model);
  const serving = runs.find((run) => run.id === release?.servingRunId);
  const others = runs.filter((run) => run !== serving);
  const candidate =
    others.find((run) => run.id === model.runId) ?? others.at(-1);
  return { candidate, others, release, runs, serving };
};

const Runs = (
  h: H,
  runs: readonly TrainingRun[],
  servingId: string | undefined,
  servingLabel: string
) =>
  Table(
    h,
    "Model runs",
    ["Run", "Started", "Dataset", "State", "Eval gate"],
    runs.map((run) => [
      run.id === servingId ? `${run.version} (${servingLabel})` : run.version,
      localTimestamp(run.startedAt),
      run.dataset,
      run.state,
      gateBadges[run.gate][1],
    ])
  );

const changeFor = (
  action: ReleaseChange["action"],
  release: ModelRelease,
  runId: string
): ReleaseChange => ({
  action,
  confirmation: true,
  expectedServingRunId: release.servingRunId,
  model: release.model,
  runId,
});

const promotionDisabled = (data: Available, candidate: TrainingRun) =>
  data.promotionBlockedReason !== undefined ||
  candidate.gate !== "passed" ||
  candidate.state !== "completed";

const releaseDisabled = (data: Available, model: State, stale: boolean) =>
  stale || model.releaseBusy || data.releaseBlockedReason !== undefined;

const releaseLabel = (release: ModelRelease | undefined, stale: boolean) => {
  if (stale) {
    return "last known";
  }
  return release?.servingVerified === false ? "last journaled" : "serving";
};

const servingNotice = (
  model: State["model"],
  version: string,
  verified: boolean,
  stale: boolean
) => {
  if (stale) {
    const label = verified
      ? "Last known serving version"
      : "Last journaled release";
    return `${label}: ${version} (stale — connection lost).`;
  }
  return verified
    ? `${modelNames[model]} is serving ${version}.`
    : `The serving version is unverified. Last journaled release: ${version}.`;
};

const Release = (
  h: H,
  data: Available,
  model: State,
  { allowed, stale }: ReleaseControls
) => {
  const { candidate, release, runs, serving } = comparison(data, model);
  const previous = runs.find((run) => run.id === release?.previousRunId);
  const previousId = release?.previousRunId;
  const disabled = releaseDisabled(data, model, stale);
  return h.section.attrs({ "aria-labelledby": "training-release" }).children(
    h.h2.attrs({ id: "training-release" }).children("Release"),
    h.p.children(
      serving
        ? servingNotice(
            model.model,
            serving.version,
            release?.servingVerified !== false,
            stale
          )
        : "The serving version is unknown."
    ),
    allowed && release
      ? h.div.class("training-actions").children(
          candidate &&
            Button(h, {
              disabled: disabled || promotionDisabled(data, candidate),
              label: `Promote ${candidate.version}`,
              onClick: Messages.Review({
                change: changeFor("promote", release, candidate.id),
              }),
              variant: "primary",
            }),
          previousId &&
            Button(h, {
              disabled,
              label: `Roll back to ${previous?.version ?? previousId}`,
              onClick: Messages.Review({
                change: changeFor("rollback", release, previousId),
              }),
              variant: "danger",
            })
        )
      : null,
    allowed
      ? null
      : h.p
          .class("muted")
          .children("Only Console operators can promote or roll back."),
    data.releaseBlockedReason
      ? h.p.class("muted").children(data.releaseBlockedReason)
      : null,
    data.promotionBlockedReason
      ? h.p.class("muted").children(data.promotionBlockedReason)
      : null,
    !data.snapshot && candidate && candidate.gate !== "passed"
      ? h.p
          .class("muted")
          .children(
            `${candidate.version} can’t be promoted until it passes the eval gate.`
          )
      : null,
    h.p.attrs({ role: "status" }).children(model.releaseNotice),
    data.history.length === 0
      ? null
      : h.ul
          .attrs({ "aria-label": "Release history" })
          .children(
            data.history.map((event) =>
              h.li
                .key(`${event.at}/${event.model}/${event.action}`)
                .children(
                  `${localTimestamp(event.at)} · ${event.actor} · ${event.action === "promote" ? "Promoted" : "Rolled back to"} ${modelNames[event.model]} ${event.version}`
                )
            )
          )
  );
};

export const TrainingRuns = (
  h: H,
  data: Available,
  model: State,
  controls: ReleaseControls
) => {
  const { candidate, others, release, runs, serving } = comparison(data, model);
  const servingLabel = releaseLabel(release, controls.stale);
  const compareLabel =
    servingLabel === "serving" ? servingLabel : `${servingLabel} release`;
  if (data.snapshot) {
    return h.div
      .class("training-stack")
      .children(
        AggregateComparison(h, data.snapshot),
        Release(h, data, { ...model, model: "email-classifier" }, controls)
      );
  }
  return h.div.class("training-stack").children(
    h.div.class("training-actions").children(
      Choice(h, {
        choices: Object.entries(modelNames),
        label: "Model",
        onPick: (value) =>
          Messages.ModelPicked({
            model: value === "gavin-voice" ? "gavin-voice" : "email-classifier",
          }),
        value: model.model,
      }),
      candidate &&
        Choice(h, {
          choices: others.map((run) => [run.id, run.version]),
          label: `Compare with ${compareLabel}`,
          onPick: (id) => Messages.RunPicked({ id }),
          value: candidate.id,
        }),
      candidate &&
        StatusBadge(
          h,
          gateBadges[candidate.gate][0],
          gateBadges[candidate.gate][1]
        )
    ),
    Runs(h, runs, serving?.id, servingLabel),
    serving && candidate
      ? [
          Scorecard(h, serving, candidate),
          LossChart(h, serving, candidate),
          Diffs(h, data, serving, candidate),
        ]
      : h.p.children("There is no second run to compare."),
    Release(h, data, model, controls)
  );
};
