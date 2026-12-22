import type { Group } from "./workloads-model.ts";

export interface Readiness {
  label: string;
  note: string;
  ready?: number;
  target?: number;
  attention?: boolean;
}

export const containerState = (
  group: Pick<Group, "kind" | "pods">
): Readiness => {
  const failed = group.pods.filter((p) => p.phase === "Failed").length;
  const active = group.pods.filter(
    (p) => p.phase !== "Succeeded" && p.phase !== "Failed"
  );
  if (!active.length) {
    if (failed) {
      return { attention: true, label: `${failed} failed`, note: "" };
    }
    return {
      label: group.pods.length ? "Completed" : "Readiness unknown",
      note: "",
    };
  }
  const reasons = active.map((p) => p.waitingReason);
  const note = containerNote(active, failed, group.kind);
  const attention = Boolean(failed || reasons.some(Boolean));
  if (
    active.some((p) => p.readyContainers === null || p.totalContainers <= 0)
  ) {
    return { attention, label: "Readiness unknown", note };
  }
  const ready = active.reduce((sum, p) => sum + (p.readyContainers ?? 0), 0);
  const target = active.reduce((sum, p) => sum + p.totalContainers, 0);
  return {
    attention: attention || ready < target,
    label: `${ready} of ${target} ${target === 1 ? "container" : "containers"} ready`,
    note,
    ready,
    target,
  };
};

const zeroTarget = (group: Group, ready: number | undefined): Readiness => {
  const remaining = group.pods.filter(
    (p) => p.phase !== "Succeeded" && p.phase !== "Failed"
  ).length;
  if (remaining) {
    return { label: `${remaining} still observed`, note: "Target of zero" };
  }
  if (ready !== undefined && ready > 0) {
    return { label: `${ready} still ready`, note: "Target of zero" };
  }
  return {
    label: ready === 0 ? "Scaled to zero" : "Target of zero",
    note: "",
  };
};

type Controller = NonNullable<
  Group["deployment"] | Group["replicaSet"] | Group["statefulSet"]
>;

export const readinessOf = (group: Group): Readiness => {
  const controller = group.deployment ?? group.replicaSet ?? group.statefulSet;
  if (!controller) {
    return containerState(group);
  }
  const { desiredReplicas: target, readyReplicas: ready } = controller;
  if (
    group.deployment &&
    group.deployment.observedGeneration !== undefined &&
    group.deployment.observedGeneration !== group.deployment.generation
  ) {
    return { label: "Waiting for an update", note: "" };
  }
  if (target === 0) {
    return zeroTarget(group, ready);
  }
  return rolloutState(controller, group.deployment?.updatedReplicas);
};
const rolloutState = (
  controller: Controller,
  updated: number | undefined
): Readiness => {
  const { desiredReplicas: target, readyReplicas: ready } = controller;
  const { note, attention } = rolloutNote(controller, updated);
  if (ready === undefined) {
    return {
      attention,
      label: "Readiness unknown",
      note: note || `Target of ${target}`,
    };
  }
  if (ready > target) {
    return {
      attention,
      label: `${ready} ready · target ${target}`,
      note: note || "Extra instances",
    };
  }
  return {
    attention: attention || ready < target,
    label: `${ready} of ${target} ${target === 1 ? "instance" : "instances"} ready`,
    note: note || (ready < target ? "Below target" : ""),
    ready,
    target,
  };
};

const containerNote = (active: Group["pods"], failed: number, kind: string) => {
  const reasons = active.map((p) => p.waitingReason);
  let note = kind === "Standalone" ? "Standalone" : "";
  if (failed) {
    note = `${failed} failed`;
  } else if (reasons.includes("CrashLoopBackOff")) {
    note = "Keeps restarting after exiting";
  } else if (
    reasons.some(
      (reason) => reason === "ImagePullBackOff" || reason === "ErrImagePull"
    )
  ) {
    note = "Can’t download the application image";
  } else if (reasons.some(Boolean)) {
    note = "Waiting to start";
  } else if (active.some((p) => p.phase === "Pending" && !p.nodeName)) {
    note = "Waiting for a machine";
  }
  return note;
};

const rolloutNote = (controller: Controller, updated: number | undefined) => {
  const target = controller.desiredReplicas;
  const conditions = "conditions" in controller ? controller.conditions : [];
  const blocked = conditions.some(
    (c) =>
      (c.type === "ReplicaFailure" && c.status === "True") ||
      (c.type === "Progressing" && c.status === "False")
  );
  const unavailable = conditions.some(
    (c) => c.type === "Available" && c.status === "False"
  );
  let note = "";
  if (blocked) {
    note = "Rollout blocked";
  } else if (unavailable) {
    const count =
      "unavailableReplicas" in controller
        ? controller.unavailableReplicas
        : undefined;
    note = count
      ? `${count} ${count === 1 ? "instance" : "instances"} unavailable`
      : "Availability below target";
  } else if (updated !== undefined && updated < target) {
    note = "Updating";
  }
  return { attention: blocked || unavailable, note };
};
