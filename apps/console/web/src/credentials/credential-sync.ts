import type { CredentialSync } from "@homelab/api/external-secrets";
import type { DeploymentInventory } from "@homelab/api/workloads";
import { Clock, DateTime, Effect, Option, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";

import { readStream } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import type { SourceState } from "../overview/overview-summary.ts";

export const credentialSyncId = "credential-sync";

// An open watch moves lastUpdatedAt only on a change or a re-list, and the
// API server can hold a quiet one for an hour.
const staleAfterMs = 90 * 60 * 1000;

const millisLeft = (timestamp: string | null, now: number) =>
  Option.match(Option.flatMap(Option.fromNullishOr(timestamp), DateTime.make), {
    onNone: () => 0,
    onSome: (at) => {
      const age = now - DateTime.toEpochMillis(at);
      return Math.abs(age) <= staleAfterMs ? staleAfterMs - age + 1 : 0;
    },
  });

const isRecent = (timestamp: string | null) =>
  millisLeft(timestamp, DateTime.toEpochMillis(DateTime.nowUnsafe())) > 0;

// Nothing redraws a quiet page, so the watch itself says when its last live
// frame stops being current.
export const expireStale = <E, R>(
  watch: Stream.Stream<CredentialSync, E, R>
): Stream.Stream<CredentialSync, E, R> =>
  watch.pipe(
    Stream.switchMap((data) => {
      if (data.status !== "live") {
        return Stream.succeed(data);
      }
      const expired: CredentialSync = { ...data, status: "reconnecting" };
      return Stream.unwrap(
        Effect.map(Clock.currentTimeMillis, (now) => {
          const left = millisLeft(data.lastUpdatedAt, now);
          return left === 0
            ? Stream.succeed(expired)
            : Stream.succeed(data).pipe(
                Stream.concat(
                  Stream.fromEffect(Effect.as(Effect.sleep(left), expired))
                )
              );
        })
      );
    })
  );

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
