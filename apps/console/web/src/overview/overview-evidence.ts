import { OverviewEvidence, overviewEvidencePath } from "@homelab/api/overview";
import type { EvictionCause, ProtectionEvidence } from "@homelab/api/overview";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "../storage/storage-number-format.ts";
import type { AffectedItem } from "./overview-incidents.ts";

export class OverviewEvidenceQuery extends Query.Service<OverviewEvidenceQuery>()(
  "overview/OverviewEvidence",
  {
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "1 minute",
    staleTime: "0 seconds",
    success: Schema.NullOr(OverviewEvidence),
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        client.get(overviewEvidencePath).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(OverviewEvidence)),
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed(() => null)
        )
    )
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

const stateText: Record<ProtectionEvidence["state"], string> = {
  current: "Current",
  disabled: "Disabled, never completed",
  failed: "Latest run failed",
  never: "Never completed",
  "not-configured": "Not deployed",
  overdue: "Overdue",
  template: "Schedule suspended, run by hand",
  unavailable: "Evidence unavailable",
};

const causeText: Record<EvictionCause, string> = {
  "local-storage-limit": "Pod exceeded its local storage limit",
  "node-disk-pressure": "Machine was short of disk",
  "node-memory-pressure": "Machine was short of memory",
  other: "Cause not recognised",
};

const time = (value: string | null) =>
  value === null ? "time not reported" : localTimestamp(value);
const size = (bytes: number | null) =>
  bytes === null ? "Not measured" : formatBytes(bytes);

const panel = <M>(
  h: Html.H<M>,
  id: string,
  title: string,
  link: { readonly href: string; readonly label: string } | null,
  ...children: readonly View.Input<M, never>[]
) =>
  h.section
    .class("overview-panel", "overview-evidence")
    .attrs({ "aria-labelledby": id })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.h2.attr("id", id).children(title),
          link ? h.a.attr("href", link.href).children(link.label) : null
        ),
      ...children
    );

const facts = <M>(h: Html.H<M>, rows: readonly (readonly [string, string])[]) =>
  h.dl
    .class("overview-facts")
    .children(
      ...rows.map(([term, value]) =>
        h.div.key(term).children(h.dt.children(term), h.dd.children(value))
      )
    );

const capacityPanel = <M>(
  h: Html.H<M>,
  work: OverviewEvidence["work"],
  risks: readonly AffectedItem[]
) => {
  const { buildStartBytes: floor, sharedAvailableBytes: free } = work;
  const margin = floor === null || free === null ? null : free - floor;
  let verdict = "Build headroom unknown";
  if (margin !== null) {
    verdict =
      margin >= 0
        ? `${formatBytes(margin)} above the build start floor`
        : `${formatBytes(-margin)} below the build start floor. New builds wait`;
  }
  const local =
    work.ephemeralLimitBytes === null
      ? size(work.ephemeralUsedBytes)
      : `${size(work.ephemeralUsedBytes)} of ${formatBytes(work.ephemeralLimitBytes)} limit`;
  let eviction = work.evictionChecked
    ? "None currently reported"
    : "Evidence unavailable";
  if (work.eviction) {
    eviction = `${causeText[work.eviction.cause]} · ${time(work.eviction.at)}`;
  }
  return panel(
    h,
    "capacity-heading",
    "Close to breaking",
    { href: AppRoute.Storage.href({}), label: "Open Storage" },
    h.p.children(h.strong.children("Work T3: ", verdict)),
    facts(h, [
      ["Shared SSD available", size(free)],
      ["Build starts at", size(floor)],
      ["Server stops below", size(work.buildStopBytes)],
      ["Pod local storage (separate)", local],
      ["Last eviction", eviction],
    ]),
    risks.length
      ? h.ul.children(
          ...risks.map((risk) =>
            h.li.key(risk.name).children(risk.name, ": ", risk.detail)
          )
        )
      : null,
    h.p
      .class("overview-provenance")
      .children(
        `Volume metrics ${time(work.sharedObservedAt)} · thresholds from the deployed app`
      )
  );
};

const protection = (reading: ProtectionEvidence) => {
  const at =
    reading.lastSuccessAt === null
      ? "No completed run recorded"
      : `Last completed ${localTimestamp(reading.lastSuccessAt)}`;
  return `${stateText[reading.state]} · ${at}`;
};

const restoreText = (dataset: OverviewEvidence["datasets"][number]) => {
  if (dataset.restoreKind === "none") {
    return "Never verified · no restore drill configured";
  }
  return dataset.restoreKind === "dump-read"
    ? `Never verified · dump read check only: ${protection(dataset.restore)}`
    : protection(dataset.restore);
};

const nextStep = (dataset: OverviewEvidence["datasets"][number]) => {
  const { backup, restore, restoreKind } = dataset;
  if (backup.state === "unavailable") {
    return "Check Console access to schedules";
  }
  if (backup.state !== "current") {
    return "Review the backup schedule and its runs";
  }
  return restoreKind === "restore" && restore.state === "current"
    ? null
    : "Run and record a restore test";
};

const protectionPanel = <M>(
  h: Html.H<M>,
  datasets: OverviewEvidence["datasets"]
) =>
  panel(
    h,
    "protection-heading",
    "Protected data",
    { href: AppRoute.Jobs.href({}), label: "View automations" },
    h.ul.class("overview-datasets").children(
      ...datasets.map((dataset) => {
        const step = nextStep(dataset);
        return h.li.key(dataset.name).children(
          h.h3.children(dataset.name),
          h.p.class("overview-provenance").children(dataset.scope),
          facts(h, [
            ["Backup", protection(dataset.backup)],
            ["Verified restore", restoreText(dataset)],
          ]),
          step ? h.p.children("Next: ", step) : null
        );
      })
    )
  );

const short = (sha: string) => sha.slice(0, 7);

const deployPanel = <M>(h: Html.H<M>, deploy: OverviewEvidence["deploy"]) => {
  const revisions =
    deploy.deployed === null
      ? "Evidence unavailable"
      : deploy.deployed
          .map(
            (item) => `${short(item.revision)} on ${item.workloads} workloads`
          )
          .join(", ") || "No revision recorded";
  // An unchanged app keeps the revision that last changed it, so an older one
  // does not mean it is behind.
  const incomplete =
    deploy.outcome === "failed" || (deploy.deferred?.length ?? 0) > 0;
  const rows: (readonly [string, string])[] = [
    ["Deployed revision", revisions],
    [
      "Latest eligible green main",
      deploy.eligible === null ? "Not published" : short(deploy.eligible),
    ],
    [
      "Last deploy pass",
      deploy.outcome === null
        ? "Evidence unavailable"
        : `${{ done: "Finished", failed: "Failed", pending: "Still pending" }[deploy.outcome]} · ${time(deploy.checkedAt)}`,
    ],
    [
      "Deferred workloads",
      deploy.deferred === null
        ? "Not published"
        : deploy.deferred.join(", ") || "None",
    ],
  ];
  if (deploy.manualRollback) {
    rows.push(["Manual change", `Console rollback ${deploy.manualRollback}`]);
  }
  return panel(
    h,
    "deploy-heading",
    "What changed",
    { href: AppRoute.Events.href({}), label: "View activity" },
    facts(h, rows),
    incomplete
      ? h.p.children(
          "Next: check the deployer run in automations before assuming a merge is live."
        )
      : null
  );
};

export const evidencePanels = <M>(
  h: Html.H<M>,
  evidence: OverviewEvidence | null | undefined,
  risks: readonly AffectedItem[]
): readonly View.Input<M, never>[] => {
  if (evidence === undefined) {
    return [];
  }
  if (evidence === null) {
    return [
      h.p
        .attrs({ role: "status" })
        .children(
          "Capacity, backup and deploy evidence is unavailable. This says nothing about the apps themselves."
        ),
    ];
  }
  return [
    capacityPanel(h, evidence.work, risks),
    protectionPanel(h, evidence.datasets),
    deployPanel(h, evidence.deploy),
    h.p
      .class("overview-provenance")
      .children(
        `Evidence from the cluster and its metrics, collected ${localTimestamp(evidence.generatedAt)}`
      ),
  ];
};
