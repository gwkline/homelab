import { isEligible } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import type { AskInput, AskResult } from "@homelab/api/ask";
import { AskRpcs } from "@homelab/api/ask";
import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import type { LogSearchResult } from "@homelab/api/log-search";
import type { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import { machineState } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Effect, Option, Stream } from "effect";

import { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import { LogSearchService } from "../logs/log-search.ts";
import { MachinesState } from "../machines-state.ts";
import { ModelInference } from "../model-inference.ts";
import { AskModel } from "./model.ts";

interface Evidence {
  readonly href: string;
  readonly id: string;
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

const sourceEvidence = (
  knowledge: KnowledgeSearchResult,
  logs: LogSearchResult | null
): readonly Evidence[] => [
  ...(knowledge._tag === "available"
    ? knowledge.response.hits.slice(0, 5).map((hit, index) => ({
        href: hit.sourceHref ?? "/knowledge",
        id: `doc-${index + 1}`,
        label: hit.title,
        summary: hit.text.slice(0, 1200),
      }))
    : []),
  ...(logs?._tag === "available"
    ? logs.entries.slice(0, 5).map((entry, index) => {
        const dateTime = new Date(Number(entry.at.slice(0, -6))).toISOString();
        return {
          href: "/logs",
          id: `log-${index + 1}`,
          label: `Logs: ${entry.namespace}/${entry.service || entry.pod}`,
          summary: `${dateTime} · ${entry.line}`,
        };
      })
    : []),
];

const watchStatus = (watch?: Pick<PodsWatch, "lastUpdatedAt" | "status">) =>
  watch?.lastUpdatedAt
    ? `${watch.status}, last observed ${watch.lastUpdatedAt}`
    : "no snapshot";

export const askHandlers = AskRpcs.toLayer(
  Effect.gen(function* () {
    const model = yield* AskModel;
    const inference = yield* ModelInference;
    const state = yield* MachinesState;
    const knowledgeSearch = yield* KnowledgeSearchService;
    const logSearch = yield* LogSearchService;
    const ask = (input: AskInput): Effect.Effect<AskResult> =>
      Effect.gen(function* () {
        const { history, question, source } = input;
        if (source !== "voice" && !model.configured) {
          return { _tag: "unconfigured" };
        }
        const query = question.trim();
        if (!query) {
          return { _tag: "unavailable" };
        }
        if (source === "voice") {
          const reply = yield* inference.chat({ ...input, question: query });
          return reply._tag === "available"
            ? {
                _tag: "answered",
                answer: reply.text,
                coverage: [],
                evidence: [],
                model: input.model,
                proposal: null,
                source,
              }
            : { _tag: "unavailable" };
        }
        const recentQuestion =
          history.findLast((turn) => turn.role === "user")?.text ?? "";
        const terms = new Set(
          `${query} ${recentQuestion}`.toLowerCase().match(/[a-z0-9-]+/gu)
        );
        const searchLogs = /\blogs?\b/iu.test(query);
        const [machines, podsResult, knowledge, logs] = yield* Effect.all(
          [
            state.machines,
            Stream.runHead(state.allPodChanges),
            knowledgeSearch({
              mode: "hybrid",
              query: query.slice(0, 500),
              topK: 5,
            }),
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
          ...sourceEvidence(knowledge, logs),
          ...clusterEvidence(machines, pods, selected, terms),
        ];
        const coverage = [
          `Knowledge: ${knowledge._tag === "available" ? `${knowledge.response.hits.length} search matches` : knowledge._tag}`,
          `Machines: ${watchStatus(machines)}`,
          `Pods: ${watchStatus(pods)}`,
          `Metrics: ${machines.usageLastUpdatedAt ? `${machines.usageUnavailable ? "stale" : "last observed"} ${machines.usageLastUpdatedAt}` : "no readings"}`,
          `Logs: ${logs?._tag === "available" ? `${logs.entries.length} recent lines in agents/sandbox (last hour)` : (logs?._tag ?? "not searched; ask about logs to include them")}`,
        ];
        const answered = yield* model.ask(
          {
            coverage,
            evidence: evidence.map(({ id, label, summary }) => ({
              id,
              label,
              summary,
            })),
            history,
            proposals: proposals.map(({ id, target }) => ({ id, target })),
            question: query,
          },
          source === undefined
            ? { model: input.model }
            : { model: input.model, source }
        );
        if (!answered) {
          return { _tag: "unavailable" };
        }
        const { reply } = answered;
        const cited = new Set(reply.citations);
        return {
          _tag: "answered",
          answer: reply.answer,
          coverage,
          evidence: evidence.filter(({ id }) => cited.has(id)),
          model: answered.model,
          proposal:
            proposals.find(({ id }) => id === reply.proposal)?.action ?? null,
          source: answered.source,
        };
      });
    return {
      AskHomelab: ask,
      AskModelStatus: () =>
        Effect.succeed(
          model.configured || inference.voiceOptions.length > 0
            ? ("configured" as const)
            : ("unconfigured" as const)
        ),
      AskModels: () =>
        model.listModels().pipe(
          Effect.map((list) => ({
            ...list,
            models: [...list.models, ...inference.voiceOptions],
          }))
        ),
    };
  })
);
