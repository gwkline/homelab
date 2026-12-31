import type { CredentialSync } from "@homelab/api/external-secrets";
import { Inspector } from "@homelab/design/PageLayout";

import type { controllerSummaryOf } from "../credentials/credential-sync.ts";
import {
  credentialIncidentOf,
  credentialSourceState,
  credentialSyncId,
} from "../credentials/credential-sync.ts";
import type { Reading } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { IssuesPageDef } from "./issues-page-def.ts";

const gapMessages = {
  denied: "No access to credential sync data",
  paused: "Credential sync updates paused",
  unavailable: "Credential sync data is unavailable",
  unconfirmed: "Credential sync is not confirmed live",
  waiting: "Checking credential sync…",
} as const;

export const CredentialRow = IssuesPageDef.fragment(
  (h, reading: Reading<CredentialSync>, selected: boolean) => {
    const incident = credentialIncidentOf(reading);
    const state = credentialSourceState(reading);
    const gap =
      state === "live"
        ? null
        : h.p
            .class("issues-notice")
            .attrs({ role: "status" })
            .children(
              reading.asOf
                ? `${gapMessages[state]} · ${state === "unconfirmed" ? "Updated" : "Last known"} at ${localTimestamp(reading.asOf)}`
                : gapMessages[state]
            );
    if (!incident) {
      return h.div.children(
        gap,
        selected && state === "live"
          ? h.p
              .attrs({ role: "status" })
              .children("No credential sync failures at the last check.")
          : null
      );
    }
    return h.div.children(
      gap,
      h.ul
        .class("issues-list")
        .attrs({ "aria-label": "Credential sync" })
        .children(
          h.li.children(
            h.button
              .class("credential-row")
              .attrs({
                "aria-pressed": selected ? "true" : "false",
                id: `issue-${credentialSyncId}`,
                type: "button",
              })
              .on("click", { _tag: "Inspect", selected: credentialSyncId })
              .children(
                h.span
                  .class("issue-name")
                  .children(h.strong.children(incident.title)),
                h.span.children(incident.summary)
              )
          )
        )
    );
  }
);

export const CredentialInspector = IssuesPageDef.fragment(
  (
    h,
    incident: NonNullable<ReturnType<typeof credentialIncidentOf>>,
    controller: ReturnType<typeof controllerSummaryOf>
  ) => {
    const { data } = incident;
    const fact = (label: string, value: string) =>
      h.div.children(h.dt.children(label), h.dd.children(value));
    return Inspector(h, {
      body: h.div
        .class("issue-evidence")
        .children(
          incident.live
            ? null
            : h.p
                .class("issues-notice")
                .attrs({ role: "status" })
                .children("Last known counts, not current."),
          h.strong.children(incident.summary),
          h.p.children(
            "This counts sync resources, not application outages. Existing credentials may keep working."
          ),
          h.dl.children(
            fact("Failing", `${data.failing} of ${data.observed} observed`),
            fact("Status not reported", String(data.unknown)),
            fact("Sync controller", controller),
            fact(
              "Evidence last updated",
              data.lastUpdatedAt
                ? localTimestamp(data.lastUpdatedAt)
                : "Not reported"
            ),
            fact(
              "Latest successful refresh among failing",
              data.lastSuccessAt
                ? localTimestamp(data.lastSuccessAt)
                : "Not reported"
            )
          ),
          h.p.children(
            "Safe next check: compare the ExternalSecret Ready conditions with these counts using read-only access, before changing anything."
          ),
          data.reasons.length
            ? h.details.children(
                h.summary.children("Technical details"),
                h.dl.children(
                  ...data.reasons.map(({ count, reason }) =>
                    fact(reason ?? "Other or unreported reason", String(count))
                  )
                )
              )
            : null
        ),
      onClose: () => ({ _tag: "Inspect" as const, selected: undefined }),
      returnTo: `issue-${credentialSyncId}`,
      title: incident.title,
    }).key(credentialSyncId);
  }
);
