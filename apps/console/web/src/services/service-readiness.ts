import type { ServicesWatch, ServiceWithPods } from "@homelab/api/services";
import type { StatusKind } from "@homelab/design/Status";

import { instanceStatus } from "../pods/instance-status.ts";

interface Readiness {
  kind: StatusKind;
  label: string;
}

// A selector match says nothing about reachability. Only count instances
// when both sides of the service-to-instance join are current.
export const serviceReadiness = (
  watch: Pick<ServicesWatch, "servicesStatus" | "podsStatus">,
  entry?: ServiceWithPods
): Readiness => {
  if (!entry || watch.servicesStatus !== "live") {
    return { kind: "unknown", label: "Readiness unknown" };
  }
  if (!Object.keys(entry.service.selector).length) {
    return {
      kind: "neutral",
      label:
        entry.service.type === "ExternalName"
          ? "External alias"
          : "No selector",
    };
  }
  if (watch.podsStatus !== "live") {
    return { kind: "unknown", label: "Readiness unknown" };
  }
  const total = entry.pods.length;
  if (!total) {
    return { kind: "warn", label: "No matching instances" };
  }
  const states = entry.pods.map(instanceStatus);
  const ready = states.filter((state) => state.kind === "ok").length;
  const unknown = states.filter((state) => state.kind === "unknown").length;
  if (unknown) {
    return {
      kind: "unknown",
      label:
        unknown === total
          ? "Readiness unknown"
          : `${ready} of ${total} ready · ${unknown} unknown`,
    };
  }
  if (!ready) {
    return { kind: "warn", label: "No ready instances" };
  }
  return {
    kind: ready === total ? "ok" : "warn",
    label: `${ready} of ${total} ready`,
  };
};
