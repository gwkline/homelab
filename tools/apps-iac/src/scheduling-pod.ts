import { parseMemoryQuantity } from "@homelab/domain/quantity";

import { entries, fields, namespace } from "./durability.ts";
import type { KubeObject } from "./objects.ts";
import type { SchedulingHost } from "./scheduling.ts";

export const isNodeHealthTaint = (key: unknown) =>
  key === "node.kubernetes.io/not-ready" ||
  key === "node.kubernetes.io/unreachable";

export type Resources = Readonly<Record<string, number>>;
type Fields = Readonly<Record<string, unknown>>;

export const volumePlacement = (
  object: KubeObject,
  pod: Fields,
  objects: readonly KubeObject[],
  pin?: string
) => {
  const spec = fields(object["spec"]);
  let missingVolumeEvidence = entries(spec["volumeClaimTemplates"]).length > 0;
  let pinned = pin !== undefined;
  const volumes = entries(pod["volumes"]).flatMap((item) => {
    const volume = fields(item);
    if (volume["hostPath"] !== undefined) {
      pinned = true;
      if (!pin) {
        missingVolumeEvidence = true;
      }
    }
    if (volume["ephemeral"] !== undefined) {
      missingVolumeEvidence = true;
    }
    const name = fields(volume["persistentVolumeClaim"])["claimName"];
    if (typeof name !== "string") {
      return [];
    }
    const claim = objects.find(
      (obj) =>
        obj.kind === "PersistentVolumeClaim" &&
        namespace(obj) === namespace(object) &&
        obj.metadata.name === name
    );
    const binding = fields(claim?.["spec"])["volumeName"];
    const pv =
      typeof binding === "string" &&
      objects.find(
        (obj) =>
          obj.kind === "PersistentVolume" && obj.metadata.name === binding
      );
    if (!pv) {
      missingVolumeEvidence = true;
      return [];
    }
    const pvSpec = fields(pv["spec"]);
    const { required } = fields(pvSpec["nodeAffinity"]);
    const local =
      pvSpec["local"] !== undefined ||
      pvSpec["hostPath"] !== undefined ||
      pvSpec["storageClassName"] === "local-path";
    pinned ||= local || required !== undefined;
    if (
      (local && required === undefined) ||
      entries(pvSpec["accessModes"]).includes("ReadWriteOncePod") ||
      (!local && entries(pvSpec["accessModes"]).includes("ReadWriteOnce"))
    ) {
      missingVolumeEvidence = true;
    }
    return required === undefined || typeof binding !== "string"
      ? []
      : [{ affinity: fields(required), name: binding }];
  });
  return { missingVolumeEvidence, pinned, volumes };
};

const quantity = (key: string, raw: unknown): number => {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return Number.NaN;
  }
  const text = String(raw);
  const value = parseMemoryQuantity(text);
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    (key.includes("/") && !Number.isInteger(value))
  ) {
    return Number.NaN;
  }
  const millicores = /^(?<value>[+]?\d*\.?\d+)m$/u.exec(text)?.groups?.[
    "value"
  ];
  if (key === "cpu") {
    return Math.ceil(
      millicores === undefined ? value * 1000 : Number(millicores)
    );
  }
  return Math.ceil(value);
};

export const add = (a: Resources, b: Resources): Resources =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [
      key,
      (a[key] ?? 0) + (b[key] ?? 0),
    ])
  );

const maximum = (a: Resources, b: Resources): Resources =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [
      key,
      Math.max(a[key] ?? 0, b[key] ?? 0),
    ])
  );

const quantities = (raw: Fields): Resources =>
  Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, quantity(key, value)])
  );

const containerResources = (container: unknown) =>
  fields(fields(container)["resources"]);

const requests = (container: unknown) => {
  const resource = containerResources(container);
  return quantities({
    ...fields(resource["limits"]),
    ...fields(resource["requests"]),
  });
};

export const effectivePodRequests = (spec: Fields): Resources | null => {
  if (
    spec["resources"] !== undefined ||
    entries(spec["containers"]).length === 0
  ) {
    return null;
  }
  let running: Resources = {};
  for (const container of entries(spec["containers"])) {
    running = add(running, requests(container));
  }
  let sidecars: Resources = {};
  let initPeak: Resources = {};
  for (const container of entries(spec["initContainers"])) {
    const request = requests(container);
    if (fields(container)["restartPolicy"] === "Always") {
      sidecars = add(sidecars, request);
    } else {
      initPeak = maximum(initPeak, add(sidecars, request));
    }
  }
  const total = add(
    maximum(add(running, sidecars), initPeak),
    quantities(fields(spec["overhead"]))
  );
  return Object.values(total).every(Number.isSafeInteger) ? total : null;
};

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export const hasBatchBounds = (object: KubeObject, pod: Fields) => {
  const controller = fields(object["spec"]);
  const spec =
    object.kind === "CronJob"
      ? fields(fields(controller["jobTemplate"])["spec"])
      : controller;
  const bounded =
    (object.kind === "CronJob" || object.kind === "Job") &&
    positive(spec["parallelism"] ?? 1) &&
    positive(spec["completions"] ?? 1) &&
    (object.kind !== "CronJob" || controller["concurrencyPolicy"] === "Forbid");
  return (
    bounded &&
    entries(pod["containers"]).length > 0 &&
    [...entries(pod["containers"]), ...entries(pod["initContainers"])].every(
      (container) => {
        const resource = containerResources(container);
        return ["cpu", "memory"].every((key) => {
          const limit = quantity(key, fields(resource["limits"])[key]);
          const request = quantity(key, fields(resource["requests"])[key]);
          return positive(request) && positive(limit) && request <= limit;
        });
      }
    )
  );
};

type Match = boolean | null;
export const all = (matches: readonly Match[]): Match => {
  if (matches.includes(false)) {
    return false;
  }
  return matches.includes(null) ? null : true;
};
const any = (matches: readonly Match[]): Match => {
  if (matches.includes(true)) {
    return true;
  }
  return matches.includes(null) ? null : false;
};

const matchRequirement = (
  raw: unknown,
  valuesByKey: Readonly<Record<string, string>>
): Match => {
  const { key, operator, values } = fields(raw);
  if (typeof key !== "string") {
    return null;
  }
  const value = Object.hasOwn(valuesByKey, key) ? valuesByKey[key] : undefined;
  const options = entries(values);
  switch (operator) {
    case "In": {
      return value !== undefined && options.includes(value);
    }
    case "NotIn": {
      return value === undefined || !options.includes(value);
    }
    case "Exists": {
      return value !== undefined;
    }
    case "DoesNotExist": {
      return value === undefined;
    }
    case "Gt":
    case "Lt": {
      const [limit] = options;
      if (value === undefined || !/^-?\d+$/u.test(value)) {
        return false;
      }
      if (typeof limit !== "string" || !/^-?\d+$/u.test(limit)) {
        return null;
      }
      return operator === "Gt"
        ? BigInt(value) > BigInt(limit)
        : BigInt(value) < BigInt(limit);
    }
    default: {
      return null;
    }
  }
};

export const matchesRequiredNodeAffinity = (
  raw: unknown,
  host: SchedulingHost
): Match => {
  if (raw === undefined) {
    return true;
  }
  return any(
    entries(fields(raw)["nodeSelectorTerms"]).map((term) => {
      const expressions = entries(fields(term)["matchExpressions"]);
      const matchFields = entries(fields(term)["matchFields"]);
      if (expressions.length + matchFields.length === 0) {
        return false;
      }
      return all([
        ...expressions.map((expression) =>
          matchRequirement(expression, host.labels)
        ),
        ...matchFields.map((expression) =>
          fields(expression)["key"] === "metadata.name" &&
          (fields(expression)["operator"] === "In" ||
            fields(expression)["operator"] === "NotIn")
            ? matchRequirement(expression, { "metadata.name": host.nodeName })
            : null
        ),
      ]);
    })
  );
};

export const fitsNode = (spec: Fields, host: SchedulingHost): Match => {
  if (typeof spec["nodeName"] === "string" && spec["nodeName"] !== "") {
    // Direct binding bypasses selectors, scheduling affinity and NoSchedule.
    return host.nodeName === spec["nodeName"] ? null : false;
  }
  const affinity = fields(spec["affinity"]);
  return all([
    Object.entries(fields(spec["nodeSelector"])).every(
      ([key, value]) =>
        typeof value === "string" &&
        Object.hasOwn(host.labels, key) &&
        host.labels[key] === value
    ),
    matchesRequiredNodeAffinity(
      fields(affinity["nodeAffinity"])[
        "requiredDuringSchedulingIgnoredDuringExecution"
      ],
      host
    ),
    host.taints.every(
      (taint) =>
        taint.effect === "PreferNoSchedule" ||
        entries(spec["tolerations"]).some((entry) => {
          const tolerance = fields(entry);
          const key = tolerance["key"] ?? "";
          const effect = tolerance["effect"] ?? "";
          if (
            (effect !== "" && effect !== taint.effect) ||
            (taint.effect === "NoExecute" &&
              tolerance["tolerationSeconds"] !== undefined)
          ) {
            return false;
          }
          return tolerance["operator"] === "Exists"
            ? key === "" || key === taint.key
            : key === taint.key &&
                (tolerance["value"] ?? "") === (taint.value ?? "");
        })
    ),
    ["podAffinity", "podAntiAffinity"].some(
      (key) =>
        entries(
          fields(affinity[key])[
            "requiredDuringSchedulingIgnoredDuringExecution"
          ]
        ).length > 0
    ) ||
    entries(spec["topologySpreadConstraints"]).some(
      (entry) => fields(entry)["whenUnsatisfiable"] !== "ScheduleAnyway"
    ) ||
    (spec["schedulerName"] !== undefined &&
      spec["schedulerName"] !== "default-scheduler")
      ? null
      : true,
  ]);
};
