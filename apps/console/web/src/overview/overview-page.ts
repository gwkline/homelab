import type { JobsWatch } from "@homelab/api/jobs";
import type { MachinesWatch } from "@homelab/api/machines";
import type { WorkloadsWatch } from "@homelab/api/workloads";
import { PageLayout } from "@homelab/design/PageLayout";
import { DateTime, Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";

import { CredentialSyncQueries } from "../credentials/credential-sync-queries.ts";
import { readCredentialSync } from "../credentials/credential-sync.ts";
import { readQuery, readStream } from "../data/reading.ts";
import { JobsClientLive } from "../jobs/jobs-client.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { MachineQueries } from "../machines/queries.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import { attentionPanel } from "./overview-attention.ts";
import { overviewEvidencePanels } from "./overview-evidence-panels.ts";
import { OverviewEvidenceQueries } from "./overview-evidence-query.ts";
import { automationCoverage, healthOf } from "./overview-health.ts";
import type { Finding } from "./overview-health.ts";
import { historyPanel } from "./overview-history-panel.ts";
import { reduceOverviewIncidents } from "./overview-incidents.ts";
import { OverviewDef, OverviewMessage } from "./overview-page-def.ts";
import { listHrefs, summaryPanel } from "./overview-summary.ts";
import type { Source, SourceState } from "./overview-summary.ts";
import { PhotosCapacity, photosPanel } from "./photos-capacity.ts";
import { recoveryPanel } from "./photos-recovery.ts";
import { photosService } from "./photos-service.ts";

import "./overview.css";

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
  const automation = batch ? automationCoverage(batch) : undefined;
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
    {
      ...source(
        "Automations",
        "Automation",
        states.automations,
        automation?.observed,
        listHrefs.Automations
      ),
      ...(automation && { automation }),
    },
  ];
};

const Overview = OverviewDef.make({
  init: () => ({ hover: null, photosDenied: false, version: 1 }),
  update: {
    Hovered: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    Noop: ($) => $.model,
    PhotosDenied: ($) => $.evolve({ photosDenied: true }),
  },
  view: (h, model) => {
    const machines = readStream(h.queries.machines);
    const workloads = readStream(h.queries.workloads);
    const batch = readStream(h.queries.batch);
    const photos = model.photosDenied
      ? ({ state: "denied" } as const)
      : Option.getOrNull(AsyncResult.value(h.queries.photos));
    const evidence = readQuery(h.queries.evidence);
    const view = reduceOverviewIncidents(
      {
        batch,
        credentials: readCredentialSync(h.queries.credentials),
        machines,
        photos,
        workloads,
      },
      evidence.data,
      DateTime.toEpochMillis(DateTime.nowUnsafe()),
      { evidenceDown: evidence.state === "down" }
    );
    const sources = sourcesOf(
      view.states,
      machines.data,
      workloads.data,
      batch.data
    );
    const attention = attentionPanel(h, view);
    return PageLayout(h, {
      body: h.div.class("overview-section-stack").children(
        view.actionableCount > 0 ? attention : null,
        summaryPanel(h, sources),
        view.actionableCount === 0 ? attention : null,
        overviewEvidencePanels(h, view),
        historyPanel(
          h,
          machines.data,
          view.states.machines,
          model.hover,
          (at, chart) => OverviewMessage.Hovered({ at, chart })
        ),
        photosPanel(h, photos, photosService(view.apps)),
        photos && "recovery" in photos
          ? recoveryPanel(h, photos.recovery)
          : null
      ),
      layout: "dashboard",
      title: h.props.title,
    });
  },
});

export const OverviewPageLive = Overview.pipe(
  Component.provide(
    Layer.mergeAll(
      CredentialSyncQueries,
      MachineQueries,
      OverviewEvidenceQueries,
      PhotosCapacity.layer,
      WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
      WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
    )
  )
);
