import { isEligible } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import type { AskInput } from "@homelab/api/ask";
import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import type { LogSearchResult } from "@homelab/api/log-search";
import type { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import { machineState } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Effect, Option, Stream } from "effect";

import type { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import type { LogSearchService } from "../logs/log-search.ts";
import type { MachinesState } from "../machines-state.ts";

interface Evidence {
  readonly href: string;
  readonly id: string;
  readonly kind?: "knowledge";
  readonly label: string;
  readonly summary: string;
}

const podPath = ({ name, namespace }: PodSummary) =>
  `/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;

const problem = (pod: PodSummary) =>
  pod.phase === "Failed" ||
  (pod.waitingReason !== null &&
    ["CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull"].includes(
      pod.waitingReason
    ));

const controller = (pod: PodSummary) =>
  pod.owners?.find((owner) => owner.controller);

const relevantPods = (
  pods: PodsWatch | undefined,
  terms: ReadonlySet<string>
) =>
  (pods?.pods ?? [])
    .toSorted(
      (a, b) =>
        Number(terms.has(b.name) || terms.has(controller(b)?.name ?? "")) -
          Number(terms.has(a.name) || terms.has(controller(a)?.name ?? "")) ||
        Number(problem(b)) - Number(problem(a))
    )
    .slice(0, 8);

const podProposals = (
  pods: PodsWatch | undefined,
  selected: readonly PodSummary[]
) =>
  pods?.status !== "live" || !pods.lastUpdatedAt
    ? []
    : selected.flatMap((pod, index) => {
        const owner = controller(pod);
        if (
          !pod.uid ||
          !owner ||
          !["ReplicaSet", "StatefulSet", "DaemonSet", "Job"].includes(
            owner.kind
          ) ||
          !problem(pod)
        ) {
          return [];
        }
        const action: ConsoleAction = {
          _tag: "DeletePod",
          confirmation: true,
          target: { name: pod.name, namespace: pod.namespace, uid: pod.uid },
        };
        return isEligible(action)
          ? [
              {
                action,
                id: `review-${index + 1}`,
                target: `${pod.namespace}/${pod.name}`,
              },
            ]
          : [];
      });

const machineEvidence = (machines: MachinesWatch["machines"]): Evidence => {
  const readings = machines.map((machine) => ({
    name: machine.name,
    readiness: machineState(machine),
  }));
  return {
    href: "/machines",
    id: "cluster",
    label: "Machines",
    summary: `${readings.filter(({ readiness }) => readiness === "Ready").length} of ${readings.length} machines report ready. ${readings
      .slice(0, 8)
      .map(({ name, readiness }) => `${name}: ${readiness}`)
      .join("; ")}`,
  };
};

const clusterEvidence = (
  machines: MachinesWatch,
  pods: PodsWatch | undefined,
  selected: readonly PodSummary[],
  terms: ReadonlySet<string>
): readonly Evidence[] => [
  ...(machines.lastUpdatedAt ? [machineEvidence(machines.machines)] : []),
  ...(machines.usageLastUpdatedAt && machines.usage.length
    ? [
        {
          href: "/machines",
          id: "metrics",
          label: "Machine usage",
          summary: machines.usage
            .toSorted(
              (a, b) => Number(terms.has(b.name)) - Number(terms.has(a.name))
            )
            .slice(0, 8)
            .map(
              ({ cpuPercent, diskPercent, memoryPercent, name }) =>
                `${name}: CPU ${percent(cpuPercent)}, memory ${percent(memoryPercent)}, disk ${percent(diskPercent)}`
            )
            .join("; "),
        },
      ]
    : []),
  ...(pods?.lastUpdatedAt
    ? [
        {
          href: "/pods",
          id: "pods",
          label: "Pods",
          summary: `${pods.pods.length} observed; ${pods.pods.filter(problem).length} failed or in a known restart/image pull backoff.`,
        },
        ...selected.map((pod, index) => ({
          href: podPath(pod),
          id: `pod-${index + 1}`,
          label: `${pod.namespace}/${pod.name}`,
          summary: `${pod.phase}; ${pod.readyContainers ?? "unknown"} of ${pod.totalContainers} containers ready${pod.waitingReason ? `; ${pod.waitingReason}` : ""}.`,
        })),
      ]
    : []),
];

const percent = (value: number | undefined) =>
  value === undefined ? "unknown" : `${Math.round(value)}%`;

const documentEvidence = (
  knowledge: KnowledgeSearchResult
): readonly Evidence[] =>
  knowledge._tag === "available"
    ? knowledge.response.hits.slice(0, 5).map((hit, index) => ({
        href: hit.sourceHref ?? "/knowledge",
        id: `doc-${index + 1}`,
        kind: "knowledge",
        label: hit.title,
        summary: hit.text.slice(0, 1200),
      }))
    : [];

const logEvidence = (logs: LogSearchResult | null): readonly Evidence[] =>
  logs?._tag === "available"
    ? logs.entries.slice(0, 5).map((entry, index) => {
        const dateTime = new Date(Number(entry.at.slice(0, -6))).toISOString();
        return {
          href: "/logs",
          id: `log-${index + 1}`,
          label: `Logs: ${entry.namespace}/${entry.service || entry.pod}`,
          summary: `${dateTime} · ${entry.line}`,
        };
      })
    : [];

const knowledgeCoverage = (result: KnowledgeSearchResult): string => {
  if (result._tag === "available") {
    const count = result.response.hits.length;
    return count === 0
      ? "Knowledge: no matching docs or runbooks"
      : `Knowledge: ${count} matching ${count === 1 ? "source" : "sources"}`;
  }
  const status = {
    denied: "access denied",
    idle: "not searched",
    unavailable: "search unavailable",
    unconfigured: "search is not configured",
  };
  return `Knowledge: ${status[result._tag]}`;
};

export const searchKnowledgeEvidence = Effect.fnUntraced(function* (
  query: string,
  search: KnowledgeSearchService["Service"]
) {
  const result = yield* search({
    mode: "hybrid",
    query: query.slice(0, 500),
    topK: 5,
  });
  return {
    available: result._tag === "available",
    coverage: knowledgeCoverage(result),
    evidence: documentEvidence(result),
  };
});

const watchStatus = (watch?: Pick<PodsWatch, "lastUpdatedAt" | "status">) =>
  watch?.lastUpdatedAt
    ? `${watch.status}, last observed ${watch.lastUpdatedAt}`
    : "no snapshot";

export const gatherEvidence = Effect.fnUntraced(function* (
  query: string,
  history: AskInput["history"],
  {
    state,
    knowledgeSearch,
    logSearch,
  }: {
    readonly state: MachinesState["Service"];
    readonly knowledgeSearch: KnowledgeSearchService["Service"];
    readonly logSearch: LogSearchService["Service"];
  }
) {
  const recentQuestion =
    history.findLast((turn) => turn.role === "user")?.text ?? "";
  const terms = new Set(
    `${query} ${recentQuestion}`.toLowerCase().match(/[a-z0-9-]+/gu)
  );
  const searchLogs = /\blogs?\b/iu.test(query);
  const topic = query
    .replace(
      /^(?:find|search)\s+(?:the\s+)?(?:docs|runbooks|knowledge)\s+(?:for|about)\s+/iu,
      ""
    )
    .trim();
  const [machines, podsResult, knowledge, logs] = yield* Effect.all(
    [
      state.machines,
      Stream.runHead(state.allPodChanges),
      searchKnowledgeEvidence(topic || query, knowledgeSearch),
      searchLogs
        ? logSearch({ namespace: "", query: "", service: "" })
        : Effect.succeed(null),
    ],
    { concurrency: "unbounded" }
  );
  const pods = Option.getOrUndefined(podsResult);
  const selected = relevantPods(pods, terms);
  const proposals = podProposals(pods, selected).filter(
    ({ action }) =>
      terms.has(action.target.name) ||
      /\b(?:actions?|fix|next|delete)\b/iu.test(query)
  );
  const evidence = [
    ...knowledge.evidence,
    ...logEvidence(logs),
    ...clusterEvidence(machines, pods, selected, terms),
  ];
  const coverage = [
    knowledge.coverage,
    `Machines: ${watchStatus(machines)}`,
    `Pods: ${watchStatus(pods)}`,
    `Metrics: ${machines.usageLastUpdatedAt ? `${machines.usageUnavailable ? "stale" : "last observed"} ${machines.usageLastUpdatedAt}` : "no readings"}`,
    `Logs: ${logs?._tag === "available" ? `${logs.entries.length} recent lines in agents/sandbox (last hour)` : (logs?._tag ?? "not searched; ask about logs to include them")}`,
  ];
  return {
    canSearchKnowledge: knowledge.available,
    coverage,
    evidence,
    proposals,
  };
});
