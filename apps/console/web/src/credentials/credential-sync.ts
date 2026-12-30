import type { CredentialSync } from "@homelab/api/external-secrets";
import type { DeploymentInventory } from "@homelab/api/workloads";
import { DateTime, Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import { readStream } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import type { SourceState } from "../overview/overview-summary.ts";

export const credentialSyncId = "credential-sync";

// An open watch moves lastUpdatedAt only on a change or a re-list, and the
// API server can hold a quiet one for an hour.
const staleAfterMs = 90 * 60 * 1000;

const isRecent = (timestamp: string | null) => {
  const at = Option.flatMap(Option.fromNullishOr(timestamp), DateTime.make);
  return (
    Option.isSome(at) &&
    Math.abs(
      DateTime.toEpochMillis(DateTime.nowUnsafe()) -
        DateTime.toEpochMillis(at.value)
    ) <= staleAfterMs
  );
};

// A dropped stream keeps its last value as a waiting success while it
// reconnects, so the server's "live" no longer describes it. Nor does it
// describe evidence too old to be current.
export const readCredentialSync = <E>(
  result: AsyncResult.AsyncResult<CredentialSync, E>
): Reading<CredentialSync> => {
  const reading = readStream(result);
  return AsyncResult.isSuccess(result) &&
    reading.state === "live" &&
    (result.waiting || !isRecent(reading.asOf))
    ? { ...reading, state: "reconnecting" }
    : reading;
};

export const credentialSourceState = ({
  asOf,
  data,
  state,
}: Reading<CredentialSync>): SourceState => {
  if (data?.status === "permission-denied") {
    return "denied";
  }
  if (data?.status === "live" && state === "live") {
    return "live";
  }
  if (asOf !== null) {
    return "paused";
  }
  return state === "down" ? "unavailable" : "waiting";
};

export const hasCredentialIncident = ({ data }: Reading<CredentialSync>) =>
  data !== null && data.failing + data.unknown > 0;

export const credentialIncidentOf = (reading: Reading<CredentialSync>) => {
  const { data } = reading;
  if (data === null || !hasCredentialIncident(reading)) {
    return null;
  }
  const live = credentialSourceState(reading) === "live";
  const unreported = `${data.unknown} of ${data.observed} ExternalSecrets have no reported status`;
  if (data.failing === 0) {
    return {
      confirmed: false,
      data,
      live,
      summary: unreported,
      title: "Credential sync status unknown",
    };
  }
  return {
    confirmed: live,
    data,
    live,
    summary: [
      `${data.failing} of ${data.observed} ExternalSecrets failing to sync`,
      ...(data.unknown ? [`${data.unknown} not reported`] : []),
    ].join(" · "),
    title: "Credential sync failing",
  };
};

// Readiness of the controller says nothing about whether resources sync.
export const controllerSummaryOf = (
  deployments: readonly DeploymentInventory[] | null
) => {
  if (deployments === null) {
    return "Controller readiness unknown";
  }
  const controller = deployments.find(
    ({ name, namespace }) =>
      namespace === "external-secrets" && name === "external-secrets"
  );
  if (!controller) {
    return "Controller not observed";
  }
  return controller.readyReplicas === undefined
    ? "Controller readiness unknown"
    : `Controller ${controller.readyReplicas} of ${controller.desiredReplicas} ready`;
};
