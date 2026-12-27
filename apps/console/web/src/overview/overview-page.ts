import type { JobsWatch } from "@homelab/api/jobs";
import type { MachinesWatch } from "@homelab/api/machines";
import type { WorkloadsWatch } from "@homelab/api/workloads";
import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";

import { readStream } from "../data/reading.ts";
import type { Reading, EnvelopeLike } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { JobsClientLive } from "../jobs/jobs-client.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { MachineQueries } from "../machines/queries.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import { attentionPanel } from "./overview-attention.ts";
import { evidencePanels, OverviewEvidenceQuery } from "./overview-evidence.ts";
import { healthOf, latestRuns, titleFor } from "./overview-health.ts";
import type { Finding } from "./overview-health.ts";
import { historyPanel } from "./overview-history-panel.ts";
import { redundancyRisks, reduceIncidents } from "./overview-incidents.ts";
import { OverviewDef, OverviewMessage } from "./overview-page-def.ts";
import { listHrefs, summaryPanel } from "./overview-summary.ts";
import type { Source, SourceState } from "./overview-summary.ts";
import { PhotosCapacity, photosPanel } from "./photos-capacity.ts";
import type { PhotosReading } from "./photos-capacity.ts";
import { recoveryFindings, recoveryPanel } from "./photos-recovery.ts";
import { photosService } from "./photos-service.ts";

import "./overview.css";

const sourceState = <A extends EnvelopeLike>(
  reading: Reading<A>,
  status: EnvelopeLike["status"] | undefined
): SourceState => {
  if (status === "permission-denied") {
    return "denied";
  }
  // A denied or reconnecting sibling watch changes the envelope, not this source.
  if (status === "live" && reading.state !== "down") {
    return "live";
  }
  if (reading.asOf !== null) {
    return "paused";
  }
  return reading.state === "down" ? "unavailable" : "waiting";
};

const diskFindings = (state: string | undefined): Finding[] =>
  state === "pressure"
    ? [
        {
          detail: "Less than 25% free · Pause imports",
          href: "#photos-heading",
          kind: "Photos",
          name: "Media disk",
          unknown: false,
        },
      ]
    : [];

// Retained data still counts what was last seen; its tile says it is old.
const sourcesOf = (
  states: Record<"apps" | "automations" | "machines", SourceState>,
  watch: MachinesWatch | null,
  workloads: WorkloadsWatch | null,
  batch: JobsWatch | null
) => {
  const known = healthOf({
    apps: workloads?.deployments ?? null,
    jobs: batch?.jobs ?? null,
    machines: watch?.machines ?? null,
  }).findings;
  const source = (
    label: Source["label"],
    kind: string,
    state: SourceState,
    total: number | undefined,
    listHref: (findings: readonly Finding[]) => string
  ): Source => {
    const findings = known.filter((item) => item.kind === kind);
    return {
      findings,
      label,
      listHref: listHref(findings),
      state,
      total: total ?? null,
    };
  };
  return [
    source(
      "Machines",
      "Machine",
      states.machines,
      watch?.machines.length,
      listHrefs.Machines
    ),
    source(
      "Apps",
      "App",
      states.apps,
      workloads?.deployments.filter((app) => app.desiredReplicas > 0).length,
      listHrefs.Apps
    ),
    source(
      "Automations",
      "Automation",
      states.automations,
      batch ? latestRuns(batch.jobs).length : undefined,
      listHrefs.Automations
    ),
  ];
};

const observe = (
  reading: Reading<MachinesWatch>,
  workloadReading: Reading<WorkloadsWatch>,
  batchReading: Reading<JobsWatch>,
  photos: PhotosReading
) => {
  const watch = reading.data;
  const workloads = workloadReading.data;
  const batch = batchReading.data;
  const states = {
    apps: sourceState(workloadReading, workloads?.deploymentStatus),
    automations: sourceState(batchReading, batch?.jobStatus),
    machines: sourceState(reading, watch?.status),
  };
  const apps = states.apps === "live" ? (workloads?.deployments ?? null) : null;
  const health = healthOf(
    {
      apps,
      jobs: states.automations === "live" ? (batch?.jobs ?? null) : null,
      machines: states.machines === "live" ? (watch?.machines ?? null) : null,
    },
    {
      extra: [
        ...diskFindings(photos?.state),
        ...recoveryFindings(photos?.recovery),
      ],
      waiting: Object.entries(states)
        .filter(([, state]) => state === "waiting")
        .map(([name]) => name),
    }
  );
  const sources = sourcesOf(states, watch, workloads, batch);
  return { apps, health, sources, states, watch };
};

const lostUpdates = (
  readings: readonly (readonly [string, SourceState, string | null])[]
) =>
  readings.flatMap(([name, state, asOf]) =>
    state === "paused" || state === "denied" || state === "unavailable"
      ? [
          `${name}: ${state === "denied" ? "no access" : "live updates lost"}${asOf ? `, last good ${localTimestamp(asOf)}` : ""}. This does not mean they are down.`,
        ]
      : []
  );

const Overview = OverviewDef.make({
  init: () => ({ hover: null, version: 1 }),
  update: {
    Hovered: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    Noop: ($) => $.model,
  },
  view: (h, model) => {
    const reading = readStream(h.queries.machines);
    const workloadReading = readStream(h.queries.workloads);
    const batchReading = readStream(h.queries.batch);
    const photos = AsyncResult.isSuccess(h.queries.photos)
      ? h.queries.photos.value
      : null;
    const { apps, health, sources, states, watch } = observe(
      reading,
      workloadReading,
      batchReading,
      photos
    );
    const evidence = AsyncResult.isSuccess(h.queries.evidence)
      ? h.queries.evidence.value
      : undefined;
    // Only live observations may join a cause: retained ones may have recovered.
    const workloads = states.apps === "live" ? workloadReading.data : null;
    const incidents = reduceIncidents({
      findings: health.findings,
      ingresses: evidence?.exposure?.ingresses ?? [],
      machines: states.machines === "live" ? (watch?.machines ?? []) : [],
      routes: evidence?.routes ?? [],
      services: evidence?.exposure?.services ?? [],
      workloads,
    });
    return PageLayout(h, {
      // Fixed-size sections come first so live updates only grow the page
      // below them.
      body: h.div.class("overview-section-stack").children(
        summaryPanel(h, sources),
        historyPanel(h, watch, states.machines, model.hover, (at, chart) =>
          OverviewMessage.Hovered({ at, chart })
        ),
        attentionPanel(
          h,
          {
            ...health,
            findings: incidents,
            title: titleFor(health, incidents),
          },
          lostUpdates([
            ["Machines", states.machines, reading.asOf],
            ["Apps", states.apps, workloadReading.asOf],
            ["Automations", states.automations, batchReading.asOf],
          ])
        ),
        ...evidencePanels(h, evidence, redundancyRisks(workloads)),
        photosPanel(h, photos, photosService(apps)),
        recoveryPanel(h, photos?.recovery)
      ),
      layout: "dashboard",
      title: h.props.title,
    });
  },
});

export const OverviewPageLive = Overview.pipe(
  Component.provide(
    Layer.mergeAll(
      MachineQueries,
      PhotosCapacity.layer,
      WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
      OverviewEvidenceQuery.layer,
      WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
    )
  )
);
