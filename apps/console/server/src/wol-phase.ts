import type { WakeStatus } from "@homelab/api/actions";
import { DateTime, Option } from "effect";

export interface WakeObservation {
  readonly checkedAt?: string;
  readonly hostHeartbeatAt?: string | null;
  readonly nodeLeaseRenewedAt?: string | null;
  readonly nodeReady?: boolean;
  readonly servicesRecovered?: boolean;
}

export const notes = {
  "fresh-host-heartbeat":
    "Observed a host heartbeat newer than the wake request.",
  "node-ready":
    "Observed the node Ready with a lease renewed after the wake request.",
  requested: "Wake requested. A packet send has not been confirmed.",
  sent: "Packet sent. This does not prove the machine woke or that an unreachable machine is powered off.",
  "services-recovered":
    "The node is Ready and the configured recovery checks passed.",
  "timed-out":
    "Recovery was not confirmed before the deadline. This does not prove the machine is powered off. No automatic follow-up was taken.",
} satisfies Record<WakeStatus["phase"], string>;

export const iso = (time: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(time));
export const timestamp = (value: string | null | undefined) =>
  DateTime.make(value ?? "").pipe(
    Option.map(DateTime.toEpochMillis),
    Option.getOrElse(() => Number.NaN)
  );

const isConsistentSnapshot = (
  observation: WakeObservation,
  requestedAt: number,
  now: number
) => {
  const checkedAt = timestamp(observation.checkedAt);
  return (
    checkedAt > requestedAt &&
    checkedAt <= now &&
    ![observation.hostHeartbeatAt, observation.nodeLeaseRenewedAt].some(
      (value) => timestamp(value) > checkedAt
    )
  );
};

export const evaluateWakePhase = (
  record: WakeStatus,
  observation: WakeObservation,
  nowMs: number,
  timeoutMs: number
): WakeStatus => {
  if (record.timedOutAt !== null || record.servicesRecoveredAt !== null) {
    return record;
  }
  const requestedAt = timestamp(record.requestedAt);
  if (nowMs - requestedAt >= timeoutMs) {
    return {
      ...record,
      note: notes["timed-out"],
      phase: "timed-out",
      timedOutAt: iso(requestedAt + timeoutMs),
    };
  }
  if (record.sentAt === null) {
    return record;
  }
  if (!isConsistentSnapshot(observation, requestedAt, nowMs)) {
    return record;
  }
  const fresh = (value: string | null | undefined) => {
    const time = timestamp(value);
    return time > requestedAt ? iso(time) : null;
  };
  const freshHeartbeatAt =
    record.freshHeartbeatAt ?? fresh(observation.hostHeartbeatAt);
  const readyLease =
    observation.nodeReady === true
      ? fresh(observation.nodeLeaseRenewedAt)
      : null;
  const nodeReadyAt =
    record.nodeReadyAt ?? (readyLease === null ? null : iso(nowMs));
  const servicesRecoveredAt =
    readyLease !== null && observation.servicesRecovered === true
      ? iso(nowMs)
      : null;
  let phase: WakeStatus["phase"] = "sent";
  if (servicesRecoveredAt !== null) {
    phase = "services-recovered";
  } else if (nodeReadyAt !== null) {
    phase = "node-ready";
  } else if (freshHeartbeatAt !== null) {
    phase = "fresh-host-heartbeat";
  }
  return {
    ...record,
    freshHeartbeatAt,
    nodeReadyAt,
    note: notes[phase],
    phase,
    servicesRecoveredAt,
  };
};
