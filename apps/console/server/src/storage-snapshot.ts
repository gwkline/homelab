import type {
  StorageObservation,
  StorageSnapshot,
  StorageValue as StorageValueType,
  StorageVolume,
} from "@homelab/api/storage";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { Result } from "effect";

const LIMIT = 250;
const KUBE_NAMESPACE = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const PVC_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;

export const usedQuery =
  `topk(${LIMIT}, max by (namespace, persistentvolumeclaim, node) ` +
  `(kubelet_volume_stats_used_bytes))`;
export const observedAtQuery =
  `topk(${LIMIT}, max by (namespace, persistentvolumeclaim, node) ` +
  `(timestamp(kubelet_volume_stats_used_bytes)))`;
export const metricQuery = (metric: string): string =>
  `topk(${LIMIT}, max by (namespace, persistentvolumeclaim, node) (${metric}))`;

const identityOf = (
  labels: Readonly<Record<string, string>>
): {
  readonly key: string;
  readonly namespace: string;
  readonly claim: string;
  readonly node: string | null;
} | null => {
  const { namespace, persistentvolumeclaim: claim, node } = labels;
  if (
    namespace === undefined ||
    claim === undefined ||
    namespace.length > 63 ||
    claim.length > 253 ||
    !KUBE_NAMESPACE.test(namespace) ||
    !PVC_NAME.test(claim)
  ) {
    return null;
  }
  return {
    claim,
    key: JSON.stringify([namespace, claim, node ?? null]),
    namespace,
    node: node === undefined || node === "" ? null : node,
  };
};

const safeValue = (sample: InstantSample | undefined): StorageValueType => {
  if (sample === undefined) {
    return { _tag: "missing" };
  }
  return sample.value >= 0
    ? { _tag: "observed", value: sample.value }
    : { _tag: "failed" };
};

const sampleMap = (
  samples: readonly InstantSample[]
): ReadonlyMap<string, InstantSample> => {
  const result = new Map<string, InstantSample>();
  for (const sample of samples) {
    const identity = identityOf(sample.labels);
    if (identity !== null) {
      const current = result.get(identity.key);
      if (current === undefined || sample.value > current.value) {
        result.set(identity.key, sample);
      }
    }
  }
  return result;
};

const valueMap = (
  source: Result.Result<readonly InstantSample[], MetricsError>
): ReadonlyMap<string, InstantSample> =>
  Result.isSuccess(source) ? sampleMap(source.success) : new Map();

const errorState = (
  errors: readonly MetricsError[]
): "denied" | "failed" | "unavailable" => {
  if (errors.some((error) => error.status === 401 || error.status === 403)) {
    return "denied";
  }
  if (errors.some((error) => error.kind === "decode")) {
    return "failed";
  }
  return "unavailable";
};

const withFailed = (
  result: Result.Result<readonly InstantSample[], MetricsError>,
  samples: ReadonlyMap<string, InstantSample>,
  key: string
): StorageValueType =>
  Result.isFailure(result) ? { _tag: "failed" } : safeValue(samples.get(key));

const dedupeValues = (
  values: ReadonlyMap<string, InstantSample>
): ReadonlyMap<
  string,
  {
    readonly key: string;
    readonly namespace: string;
    readonly claim: string;
    readonly node: string | null;
  }
> => {
  const identities = new Map<
    string,
    {
      readonly key: string;
      readonly namespace: string;
      readonly claim: string;
      readonly node: string | null;
    }
  >();
  for (const sample of values.values()) {
    const identity = identityOf(sample.labels);
    if (identity !== null) {
      identities.set(identity.key, identity);
    }
  }
  return identities;
};

const growthMap = (
  current: ReadonlyMap<string, InstantSample>,
  previous: ReadonlyMap<string, InstantSample>,
  previousResult: Result.Result<readonly InstantSample[], MetricsError>
): ReadonlyMap<string, StorageValueType> => {
  const growth = new Map<string, StorageValueType>();
  for (const [key, sample] of current) {
    const old = previous.get(key);
    if (Result.isFailure(previousResult)) {
      growth.set(key, { _tag: "failed" });
    } else if (old === undefined) {
      growth.set(key, { _tag: "missing" });
    } else {
      growth.set(key, { _tag: "observed", value: sample.value - old.value });
    }
  }
  return growth;
};

export const volumeSnapshot = (
  usedResult: Result.Result<readonly InstantSample[], MetricsError>,
  availableResult: Result.Result<readonly InstantSample[], MetricsError>,
  capacityResult: Result.Result<readonly InstantSample[], MetricsError>,
  previousResult: Result.Result<readonly InstantSample[], MetricsError>,
  observedAtResult: Result.Result<readonly InstantSample[], MetricsError>,
  queriedAt: string
): StorageSnapshot => {
  const used = valueMap(usedResult);
  const available = valueMap(availableResult);
  const capacity = valueMap(capacityResult);
  const previous = valueMap(previousResult);
  const observedAt = valueMap(observedAtResult);
  const keys = new Set([
    ...used.keys(),
    ...available.keys(),
    ...capacity.keys(),
    ...observedAt.keys(),
  ]);
  const identities = dedupeValues(
    new Map([...used, ...available, ...capacity, ...observedAt])
  );
  const grouped = new Map<
    string,
    { claim: string; namespace: string; observations: StorageObservation[] }
  >();
  let incomplete = false;
  for (const key of keys) {
    const identity = identities.get(key);
    if (identity === undefined) {
      continue;
    }
    const reading: StorageObservation = {
      available: withFailed(availableResult, available, key),
      capacity: withFailed(capacityResult, capacity, key),
      growthBytes24h: growthMap(used, previous, previousResult).get(key) ?? {
        _tag: "missing",
      },
      lastObservedAt: withFailed(observedAtResult, observedAt, key),
      node: identity.node,
      used: withFailed(usedResult, used, key),
    };
    if (
      [
        reading.used,
        reading.available,
        reading.capacity,
        reading.lastObservedAt,
      ].some((value) => value._tag !== "observed")
    ) {
      incomplete = true;
    }
    const claimKey = `${identity.namespace}\u0000${identity.claim}`;
    const group = grouped.get(claimKey) ?? {
      claim: identity.claim,
      namespace: identity.namespace,
      observations: [],
    };
    group.observations.push(reading);
    grouped.set(claimKey, group);
  }
  const volumes: StorageVolume[] = [...grouped.values()]
    .toSorted(
      (a, b) =>
        a.namespace.localeCompare(b.namespace) || a.claim.localeCompare(b.claim)
    )
    .slice(0, LIMIT);
  const malformed = [
    usedResult,
    availableResult,
    capacityResult,
    previousResult,
    observedAtResult,
  ].some(
    (result) =>
      Result.isSuccess(result) &&
      result.success.some(
        (sample) => identityOf(sample.labels) === null || sample.value < 0
      )
  );
  const errors = [
    usedResult,
    availableResult,
    capacityResult,
    previousResult,
    observedAtResult,
  ].flatMap((result) => (Result.isFailure(result) ? [result.failure] : []));
  const failedCount = [usedResult, availableResult, capacityResult].filter(
    Result.isFailure
  ).length;
  let state: StorageSnapshot["state"];
  if (malformed) {
    state = "failed";
  } else if (errors.length > 0) {
    state = failedCount === 3 ? errorState(errors) : "partial";
  } else if (volumes.length === 0) {
    state = "empty";
  } else {
    state = incomplete ? "partial" : "available";
  }
  return { queriedAt, state, volumes };
};
