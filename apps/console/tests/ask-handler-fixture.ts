import { Effect, Layer, Stream } from "effect";
import { vi } from "vitest";

import { askHandlers } from "../server/src/ask/ask.ts";
import { AskModel } from "../server/src/ask/model.ts";
import { KnowledgeSearchService } from "../server/src/knowledge/knowledge-search.ts";
import { LogSearchService } from "../server/src/logs/log-search.ts";
import { MachinesState } from "../server/src/machines-state.ts";
import { modelsFixture } from "../server/src/models-fixture.ts";

export const casualTurns = [
  ["what up bitc", "Hey! What's up?"],
  ["nah I mean bitch", "Got it, you were saying hi."],
  ["bruh I said what up bitch", "Not much! How are you?"],
] as const;

export const setupAskHandlers = () => {
  const source = {
    href: "/knowledge",
    label: "Runbook",
    summary: "The runbook is in the team wiki.",
  };
  const ask = vi.fn<AskModel["Service"]["ask"]>((input) => {
    if (input.question === "yo") {
      return Effect.succeed(null);
    }
    const casualReply = casualTurns.find(
      ([question]) => question === input.question
    )?.[1];
    return Effect.succeed({
      model: "test-model",
      reply: {
        answer: casualReply ?? source.summary,
        citations: ["doc-1"],
        proposal: "review-1",
      },
      source: "homelab",
      steps: [],
    });
  });
  const knowledge = vi.fn<KnowledgeSearchService["Service"]>((input) =>
    Effect.succeed({
      _tag: "available",
      response: {
        hits: [
          {
            anchors: [],
            fusedRank: 1,
            fusedScore: 1,
            namespace: "test",
            sourceHref: source.href,
            sourceId: "runbook",
            sourceKind: "file",
            sourcePath: "runbook.md",
            text: source.summary,
            title: source.label,
            versionCommit: null,
            versionStatus: "current",
          },
        ],
        mode: input.mode,
        namespace: "test",
        totalCandidates: 1,
      },
    })
  );
  const logs = vi.fn<LogSearchService["Service"]>(() =>
    Effect.succeed({ _tag: "unavailable" })
  );
  const machines = vi.fn(() => ({
    lastUpdatedAt: "2026-12-24T00:00:00Z",
    machines: [],
    since: null,
    status: "live" as const,
    usage: [],
    usageIssues: [],
    usageLastUpdatedAt: null,
    usageTrend: { cpu: [], cpuStale: false, memory: [], memoryStale: false },
    usageUnavailable: false,
  }));
  const pods = vi.fn(() => ({
    lastUpdatedAt: "2026-12-24T00:00:00Z",
    pods: [],
    since: null,
    status: "live" as const,
  }));
  const handlers = askHandlers.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(AskModel, {
          ask,
          configured: true,
          discovery: () => Effect.die("Unused in handler tests"),
          health: () => Effect.die("Unused in handler tests"),
          listModels: () =>
            Effect.succeed({
              macConfigured: false,
              macOnline: false,
              models: [],
            }),
        }),
        Layer.succeed(KnowledgeSearchService, knowledge),
        Layer.succeed(LogSearchService, logs),
        Layer.succeed(MachinesState, {
          allPodChanges: Stream.fromEffect(Effect.sync(pods)),
          machineChanges: Stream.empty,
          machines: Effect.sync(machines),
          podChanges: () => Stream.empty,
          podDetailChanges: () => Stream.empty,
          podsOnMachine: () => Effect.succeed([]),
        }),
        modelsFixture(false)
      )
    )
  );
  return { ask, handlers, knowledge, logs, machines, pods, source };
};
