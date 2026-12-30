import type { FleetSnapshotResponse } from "@homelab/api/machines";
import { StatusDot } from "@homelab/design/Status";
import type { PersonalCoverage } from "@homelab/domain/personal-coverage";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

type Snapshot = NonNullable<FleetSnapshotResponse["snapshot"]>;

export interface FleetEvidence {
  readonly coverage?: PersonalCoverage;
  readonly notice: string | null;
  readonly snapshot: Snapshot | null;
}

const snapshotNotices = {
  malformed: "Fleet snapshot has an invalid format",
  stale: "Fleet snapshot is stale",
  unconfigured: null,
  unreadable: "Fleet snapshot could not be read",
} as const;

export const fleetEvidenceOf = <E>(
  result: AsyncResult.AsyncResult<FleetSnapshotResponse, E>
): FleetEvidence => {
  if (AsyncResult.isFailure(result)) {
    return { notice: "Fleet snapshot unavailable", snapshot: null };
  }
  if (!AsyncResult.isSuccess(result)) {
    return { notice: null, snapshot: null };
  }
  const { snapshot, status } = result.value;
  // A personal snapshot has no host inventory, so no machine is assessed or
  // reported as unregistered from it.
  if (snapshot?.coverage) {
    return {
      coverage: snapshot.coverage,
      notice:
        status === "ok"
          ? "Fleet snapshot covers personal workloads only"
          : snapshotNotices[status],
      snapshot: null,
    };
  }
  return status === "ok"
    ? { notice: null, snapshot }
    : { notice: snapshotNotices[status], snapshot: null };
};

export const FleetNotice = <M>(h: Html.H<M>, notice: string | null) =>
  notice === null
    ? null
    : h.p
        .attrs({ role: "status" })
        .class("fleet-notice")
        .children(
          StatusDot(h, "warn", notice),
          " · Published signals are unknown."
        );
