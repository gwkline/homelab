import { Icon } from "@homelab/design/Icon";
import { StatusBadge } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { formatBytes } from "../storage/storage-number-format.ts";
import {
  checkedAt,
  evidenceNotice,
  panel,
  statusCopy,
  storageLink,
} from "./overview-evidence-primitives.ts";
import type { OverviewIncidents } from "./overview-incidents.ts";
import { protectionPanel } from "./overview-protection-panel.ts";

const measure = (bytes: number | null) =>
  bytes === null ? "Unavailable" : formatBytes(bytes);

const capacityPanel = <M>(h: Html.H<M>, view: OverviewIncidents) => {
  const data = view.capacity;
  return panel(h, "overview-work-capacity").children(
    h.div
      .class("overview-panel-heading")
      .children(
        h.h2.attr("id", "overview-work-capacity").children("Work T3 capacity"),
        storageLink(h)
      ),
    evidenceNotice(h, view, "work-t3"),
    data
      ? h.dl
          .class("evidence-metrics")
          .children(
            h.div.children(
              h.dt.children("Shared SSD available"),
              h.dd.children(measure(data.sharedSsdAvailableBytes))
            ),
            h.div.children(
              h.dt.children("Build start floor"),
              h.dd.children(measure(data.buildStartFloorBytes))
            ),
            h.div.children(
              h.dt.children("Build margin"),
              h.dd.children(measure(data.buildMarginBytes))
            ),
            h.div.children(
              h.dt.children("SSD sample time"),
              h.dd.children(checkedAt(h, data.observedAt))
            ),
            h.div.children(
              h.dt.children("Server threshold"),
              h.dd.children(measure(data.serverThresholdBytes))
            ),
            h.div.children(
              h.dt.children("Pod ephemeral storage"),
              h.dd.children(
                `${measure(data.ephemeralUsedBytes)} used / ${measure(data.ephemeralLimitBytes)} limit`
              )
            )
          )
      : h.p.class("evidence-muted").children("No capacity evidence received."),
    data && data.sharedSsdAvailableBytes === null
      ? h.p
          .class("evidence-muted")
          .children(
            "No current shared SSD reading. Build capacity cannot be confirmed."
          )
      : null,
    data?.lastEvictionCause
      ? h.p
          .class("evidence-eviction")
          .children(Icon(h, { name: "triangleAlert" }), data.lastEvictionCause)
      : null,
    data?.colocatedPvcClaims.length
      ? h.p
          .class("evidence-muted")
          .children(
            "Claims sharing the measured SSD: ",
            data.colocatedPvcClaims.join(", "),
            ". This is one filesystem reading, not a sum of claim capacities."
          )
      : null
  );
};

const passCopy = {
  failed: "Failed",
  partial: "Partial",
  succeeded: "Succeeded",
  unknown: "Unknown",
} as const;

const passTone = {
  failed: "danger",
  partial: "warn",
  succeeded: "neutral",
  unknown: "neutral",
} as const;

const deployPanel = <M>(h: Html.H<M>, view: OverviewIncidents) => {
  const { deploy } = view;
  return panel(h, "overview-deploy").children(
    h.div
      .class("overview-panel-heading")
      .children(
        h.h2.attr("id", "overview-deploy").children("Deploy status"),
        deploy?.detailsHref
          ? h.a.attr("href", deploy.detailsHref).children("Deploy details")
          : null
      ),
    evidenceNotice(h, view, "deploy"),
    deploy?.state === "partial"
      ? h.p.class("evidence-muted").children("Incomplete deploy evidence.")
      : null,
    deploy
      ? h.dl
          .class("evidence-metrics")
          .children(
            h.div.children(
              h.dt.children("Deployed Work T3 revision"),
              h.dd.children(
                deploy.deployedRevision
                  ? h.code.children(deploy.deployedRevision)
                  : "Unknown"
              )
            ),
            h.div.children(
              h.dt.children("Latest eligible green main"),
              h.dd.children(
                deploy.latestGreenMainRevision
                  ? h.code.children(deploy.latestGreenMainRevision)
                  : "Unknown"
              )
            ),
            h.div.children(
              h.dt.children("Last deploy pass"),
              h.dd.children(
                StatusBadge(
                  h,
                  passTone[deploy.lastPassOutcome],
                  passCopy[deploy.lastPassOutcome]
                ),
                " · ",
                checkedAt(h, deploy.lastPassAt)
              )
            )
          )
      : h.p.class("evidence-muted").children("No deploy evidence received."),
    deploy?.deferredWorkloads.length
      ? h.div
          .class("evidence-deploy-list")
          .children(
            h.h3.children("Deferred workloads"),
            h.ul.children(
              ...deploy.deferredWorkloads.map(({ name, namespace, reason }) =>
                h.li
                  .key(`${namespace}/${name}`)
                  .children(`${namespace}/${name} · ${reason}`)
              )
            )
          )
      : null,
    deploy?.manualChanges.length
      ? h.div
          .class("evidence-deploy-list")
          .children(
            h.h3.children("Manual changes"),
            h.ul.children(
              ...deploy.manualChanges.map(({ detectedAt, resource, summary }) =>
                h.li
                  .key(`${resource} ${detectedAt}`)
                  .children(
                    resource,
                    " · ",
                    summary,
                    " · ",
                    checkedAt(h, detectedAt)
                  )
              )
            )
          )
      : null,
    deploy?.nextStep ? h.p.children(deploy.nextStep) : null
  );
};

const observationLabel = (id: string, state: keyof typeof statusCopy) => {
  if (state !== "live") {
    return "Last known at ";
  }
  return id === "work-t3" ? "Sampled " : "Last checked ";
};

const provenancePanel = <M>(h: Html.H<M>, view: OverviewIncidents) =>
  panel(h, "overview-provenance").children(
    h.div
      .class("overview-panel-heading")
      .children(
        h.h2.attr("id", "overview-provenance").children("Data provenance")
      ),
    h.ul
      .class("evidence-freshness", "evidence-list")
      .children(
        ...view.freshness.map(({ id, label, lastGoodAt, state }) =>
          h.li
            .key(id)
            .children(
              h.strong.children(label),
              StatusBadge(
                h,
                state === "stale" || state === "paused" ? "warn" : "neutral",
                statusCopy[state]
              ),
              lastGoodAt
                ? h.span
                    .class("evidence-muted")
                    .children(
                      observationLabel(id, state),
                      checkedAt(h, lastGoodAt)
                    )
                : null
            )
        )
      )
  );

export const overviewEvidencePanels = <M>(
  h: Html.H<M>,
  view: OverviewIncidents
) =>
  h.div
    .class("overview-evidence-grid")
    .children(
      capacityPanel(h, view),
      deployPanel(h, view),
      protectionPanel(h, view),
      provenancePanel(h, view)
    );
