import type { ExternalSecretsWatch } from "@homelab/api/external-secrets";
import { Status } from "@homelab/design/Status";
import type {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";
import type { Html } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { OverviewDef } from "./overview-page-def.ts";

const reasons = {
  InvalidProviderConfig: "The provider configuration is invalid",
  SecretSyncedError: "The operator could not sync this secret",
  ValidationFailed: "The operator could not validate this store",
};

const outcome = (row: SecretStoreHealth, ready: string, failed: string) => {
  if (row.condition === "ready") {
    return ready;
  }
  return row.condition === "failed" ? failed : "Status unknown";
};

const sourceStatus = <M>(
  h: Html.H<M>,
  source: ExternalSecretsWatch[keyof ExternalSecretsWatch] | undefined,
  label: string,
  disconnected: boolean
) => {
  const last = source?.lastUpdatedAt;
  if (disconnected || source?.status === "reconnecting") {
    return last
      ? h.p
          .attrs({ role: "status" })
          .children(
            `${label} updates paused · Last observed ${localTimestamp(last)}`
          )
      : h.p
          .attrs({ role: "status" })
          .children(`${label} status is unavailable.`);
  }
  if (source?.status === "permission-denied") {
    return h.p
      .attrs({ role: "status" })
      .children(
        `No access to ${label.toLowerCase()} status.`,
        last ? ` Last observed ${localTimestamp(last)}.` : ""
      );
  }
  return source
    ? null
    : h.p
        .attrs({ role: "status" })
        .children(`Waiting for ${label.toLowerCase()} status…`);
};

const interval = (row: ExternalSecretHealth) => {
  if (row.refreshPolicy === "OnChange") {
    return "When the ExternalSecret changes";
  }
  if (row.refreshPolicy === "CreatedOnce") {
    return "Create once";
  }
  return row.refreshInterval ?? "Unknown";
};

const rank = { failed: 0, ready: 2, unknown: 1 };
const badge = {
  failed: "danger",
  ready: "neutral",
  unknown: "unknown",
} as const;

const storeRows = <M>(
  h: Html.H<M>,
  stores: ExternalSecretsWatch["stores"] | undefined,
  disconnected: boolean
) => {
  if (!stores?.rows.length) {
    return stores?.status === "live" && !disconnected
      ? h.p.children("No cluster secret stores observed.")
      : null;
  }
  return h.ul.children(
    stores.rows
      .toSorted(
        (a, b) =>
          rank[a.condition] - rank[b.condition] || a.name.localeCompare(b.name)
      )
      .map((row) =>
        h.li
          .key(row.name)
          .children(
            h.strong.children(
              row.name === "onepassword" ? "1Password" : row.name
            ),
            " ",
            Status(h, badge[row.condition], outcome(row, "Ready", "Not ready")),
            row.reason ? ` · ${reasons[row.reason]}` : ""
          )
      )
  );
};

export const ExternalSecretsPanel = OverviewDef.fragment((h) => {
  const reading = readQuery(h.queries.externalSecrets);
  const disconnected = reading.state === "down";
  const { secrets, stores } = reading.data ?? {};
  const rows =
    secrets?.rows.toSorted(
      (a, b) =>
        rank[a.condition] - rank[b.condition] ||
        `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`)
    ) ?? [];
  const current = secrets?.status === "live" && !disconnected;
  return h.section
    .class("overview-panel", "external-secrets")
    .attrs({
      "aria-labelledby": "external-secrets-heading",
    })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.h2.attr("id", "external-secrets-heading").children("Secret sync")
        ),
      h.h3.children("Cluster secret stores"),
      sourceStatus(h, stores, "Store", disconnected),
      storeRows(h, stores, disconnected),
      h.h3.children("External secrets"),
      sourceStatus(h, secrets, "Secret sync", disconnected),
      current && rows.length === 0
        ? h.p.children("No external secrets observed.")
        : null,
      rows.length
        ? h.ul.children(
            rows.map((row) =>
              h.li
                .key(row.uid)
                .children(
                  h.details.children(
                    h.summary.children(
                      h.strong.children(`${row.namespace}/${row.name}`),
                      " ",
                      Status(
                        h,
                        badge[row.condition],
                        outcome(row, "Synced", "Sync failed")
                      )
                    ),
                    h.dl.children(
                      h.dt.children("Last successful sync"),
                      h.dd.children(
                        row.lastSync
                          ? h.time
                              .attr("datetime", row.lastSync)
                              .children(localTimestamp(row.lastSync))
                          : "Not reported"
                      ),
                      h.dt.children("Refresh interval"),
                      h.dd.children(interval(row)),
                      h.dt.children("Store"),
                      h.dd.children(
                        row.store
                          ? `${row.store.name} (${row.store.kind === "ClusterSecretStore" ? "cluster store" : "namespace store"})`
                          : "Not reported"
                      )
                    ),
                    row.reason ? h.p.children(reasons[row.reason]) : null,
                    h.children.resync(row.uid)
                  )
                )
            )
          )
        : null
    );
});
