// The fixture world's shapes: every object is the shape the real APIs
// produce, so the console renders fixture data the way it renders a
// live cluster.
import type { PodSummary } from "@homelab/domain/pod";

// The namespaces this cluster actually runs (deploy/namespaces), with
// the Pod Security labels their manifests declare.
export interface FixtureNamespace {
  readonly created: string;
  readonly name: string;
  readonly phase: "Active" | "Terminating";
  readonly podSecurity: {
    readonly audit: string | null;
    readonly enforce: string | null;
    readonly warn: string | null;
  };
}

export interface FixtureMachine {
  readonly cpuCores: number;
  readonly created: string;
  readonly disk: { readonly base: number; readonly creepPerDay: number } | null;
  readonly internalIp: string;
  readonly memoryGiB: number;
  readonly name: string;
  readonly ready: boolean;
  readonly roles: readonly string[];
}

export interface FixturePod {
  readonly created: string;
  readonly name: string;
  readonly namespace: string;
  readonly nodeName: string | null;
  readonly phase: PodSummary["phase"];
  readonly readyContainers: number;
  readonly totalContainers: number;
  readonly restarts: number;
  readonly waitingReason: string | null;
}

export interface FixtureVolume {
  readonly capacityGiB: number;
  readonly name: string;
  readonly namespace: string;
  readonly node: string;
  readonly readOnly: boolean;
}

export interface FixtureEvent {
  readonly count: number;
  readonly involvedObject: { readonly kind: string; readonly name: string };
  readonly message: string;
  readonly reason: string;
  readonly type: "Normal" | "Warning";
}

export interface FixtureMetricSeries {
  readonly labels: { readonly node: string };
  readonly samples: readonly { readonly at: number; readonly value: number }[];
}

export interface FixtureLogLine {
  readonly at: number;
  readonly line: string;
  readonly pod: string;
}

export interface FixtureWorld {
  readonly events: readonly FixtureEvent[];
  readonly logLines: readonly FixtureLogLine[];
  readonly machines: readonly FixtureMachine[];
  readonly metricSeries: readonly FixtureMetricSeries[];
  readonly namespaces: readonly FixtureNamespace[];
  readonly pods: readonly FixturePod[];
  readonly volumes: readonly FixtureVolume[];
}
