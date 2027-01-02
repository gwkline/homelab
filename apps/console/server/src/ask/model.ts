import type {
  AskInput,
  AskHealthStatus,
  AskModelOption,
  AskModelsResult,
} from "@homelab/api/ask";
import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";

import type { ModelReply } from "./decode.ts";
import type { BackendConfig } from "./model-backend.ts";
import { backendHealth, listBackend, makeBackend } from "./model-backend.ts";
import type { AskLimits, ModelInput } from "./model-request.ts";
import { defaultAskLimits, makeAskModel } from "./model-request.ts";
import type { ToolStep } from "./tool.ts";

type Selection = Pick<AskInput, "model"> & {
  readonly source?: "homelab" | "mac";
};

interface Answer {
  readonly model: string;
  readonly reply: ModelReply;
  readonly source: AskModelOption["source"];
  readonly steps: readonly ToolStep[];
}

interface Registry {
  readonly ask: (
    input: ModelInput,
    selection?: Selection
  ) => Effect.Effect<Answer | null>;
  readonly configured: boolean;
  readonly discovery: () => Effect.Effect<AskModelsResult["homelabStatus"]>;
  readonly health: () => Effect.Effect<{
    homelab: AskHealthStatus;
    mac: AskHealthStatus;
    ok: boolean;
  }>;
  readonly listModels: () => Effect.Effect<AskModelsResult>;
}

export class AskModel extends Context.Service<AskModel, Registry>()(
  "console/AskModel"
) {}

export const makeAskModelRegistry = Effect.fnUntraced(function* (
  homelabConfig: BackendConfig,
  macConfig: BackendConfig,
  fetcher: typeof fetch = globalThis.fetch,
  timeout?: Duration.Input,
  limits: Partial<AskLimits> = {}
): Effect.fn.Return<Registry> {
  const homelab = yield* makeBackend(homelabConfig, "homelab", fetcher);
  const mac = yield* makeBackend(macConfig, "mac", fetcher);
  const sources = { homelab, mac };
  const configured = homelab !== null || mac !== null;
  return {
    ask: (input, selection) =>
      Effect.gen(function* () {
        const backend = selection?.source
          ? sources[selection.source]
          : (homelab ?? mac);
        if (!backend) {
          return null;
        }
        const model = selection?.model ?? backend.model;
        if (!backend.ids.includes(model)) {
          const ids = yield* backend.discover;
          if (!ids?.includes(model)) {
            return null;
          }
        }
        const ask = makeAskModel(
          backend.config.endpoint,
          model,
          backend.config.apiKey,
          fetcher,
          timeout,
          limits
        );
        const result = ask === null ? null : yield* ask(input);
        return result
          ? {
              model,
              reply: result.reply,
              source: backend.source,
              steps: result.steps,
            }
          : null;
      }),
    configured,
    // Lists the homelab's models without the completion that health runs.
    discovery: () =>
      homelab
        ? Effect.map(homelab.probe, ({ status }) => status)
        : Effect.succeed("unconfigured" as const),
    health: () =>
      Effect.all([backendHealth(homelab), backendHealth(mac)], {
        concurrency: 2,
      }).pipe(
        Effect.map(([primary, optional]) => ({
          homelab: primary,
          mac: optional,
          ok: !configured || primary === "healthy" || optional === "healthy",
        }))
      ),
    listModels: () =>
      Effect.all([listBackend(homelab), listBackend(mac)], {
        concurrency: 2,
      }).pipe(
        Effect.map(([primary, optional]) => ({
          homelabHealth: primary.health,
          homelabStatus: primary.status,
          macConfigured: mac !== null,
          macHealth: optional.health,
          macOnline: optional.online,
          macStatus: optional.status,
          models: [...primary.models, ...optional.models],
        }))
      ),
  };
});

const backendConfig = (url: string, prefix: string, apiKey: string) =>
  Effect.gen(function* () {
    const endpoint = yield* Config.String(url).pipe(Config.withDefault(""));
    const model = yield* Config.String(prefix).pipe(Config.withDefault(""));
    const models = yield* Config.String(`${prefix}S`).pipe(
      Config.withDefault("")
    );
    const key = yield* Config.Redacted(apiKey).pipe(Config.option);
    return {
      ...(Option.isSome(key) ? { apiKey: key.value } : {}),
      endpoint,
      model,
      models,
    };
  });

export const AskModelLive = Layer.effect(
  AskModel,
  Effect.gen(function* () {
    const homelab = yield* backendConfig(
      "CONSOLE_ASK_MODEL_URL",
      "CONSOLE_ASK_MODEL",
      "CONSOLE_ASK_MODEL_API_KEY"
    );
    const mac = yield* backendConfig(
      "CONSOLE_ASK_MAC_URL",
      "CONSOLE_ASK_MAC_MODEL",
      "CONSOLE_ASK_MAC_API_KEY"
    );
    const seconds = Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1)
    );
    const timeout = yield* Config.schema(
      seconds,
      "CONSOLE_ASK_TIMEOUT_SECONDS"
    ).pipe(Config.withDefault(25));
    const maxSteps = yield* Config.schema(
      seconds,
      "CONSOLE_ASK_MAX_STEPS"
    ).pipe(Config.withDefault(6));
    const stepTimeout = yield* Config.schema(
      seconds,
      "CONSOLE_ASK_STEP_TIMEOUT_SECONDS"
    ).pipe(Config.withDefault(45));
    const toolTimeout = yield* Config.schema(
      seconds,
      "CONSOLE_ASK_TOOL_TIMEOUT_SECONDS"
    ).pipe(Config.withDefault(20));
    const registry = yield* makeAskModelRegistry(
      homelab,
      mac,
      globalThis.fetch,
      Duration.seconds(timeout),
      {
        ...defaultAskLimits(Duration.seconds(timeout)),
        maxSteps,
        stepTimeout: Duration.seconds(stepTimeout),
        toolTimeout: Duration.seconds(toolTimeout),
      }
    );
    yield* Effect.forkScoped(registry.health(), { startImmediately: true });
    return registry;
  })
);

const fixtureModels = [
  { id: "qwen3:8b", label: "Qwen 3 8B · Homelab", source: "homelab" },
  { id: "gemma4:e4b", label: "Gemma 4 E4B · Homelab", source: "homelab" },
  { id: "qwen4:35b-a3b", label: "Qwen 4 35B-A3B · Mac MLX", source: "mac" },
] as const;

const fixtureReply = (input: ModelInput): ModelReply => {
  const featured = new Set(["doc-1", "log-1", "cluster", "metrics", "pod-1"]);
  const evidence = input.evidence.filter(({ id }) => featured.has(id));
  const [proposal] = input.proposals;
  return {
    answer: [
      "Here’s what Console found in the fixture homelab:",
      ...evidence.map(({ label, summary }) => `${label}: ${summary}`),
      ...(proposal
        ? [
            `You can review deleting the unhealthy pod ${proposal.target}. Nothing has been changed.`,
          ]
        : []),
    ]
      .join("\n\n")
      .slice(0, 4000),
    citations: evidence.map(({ id }) => id),
    proposal: proposal?.id ?? null,
  };
};

export const AskModelFixture = Layer.succeed(AskModel, {
  ask: (input, selection) => {
    const model = fixtureModels.find(
      ({ id, source }) =>
        (selection?.model === undefined || selection.model === id) &&
        source === (selection?.source ?? "homelab")
    );
    return Effect.succeed(
      model
        ? {
            model: model.id,
            reply: fixtureReply(input),
            source: model.source,
            steps:
              (input.tools?.length ?? 0) > 0
                ? [
                    {
                      name: "search_knowledge",
                      ok: true,
                      summary: "Fixture knowledge lookup",
                    },
                  ]
                : [],
          }
        : null
    );
  },
  configured: true,
  discovery: () => Effect.succeed("listed"),
  health: () =>
    Effect.succeed({ homelab: "healthy", mac: "healthy", ok: true }),
  listModels: () =>
    Effect.succeed({
      homelabHealth: "healthy",
      homelabStatus: "listed",
      macConfigured: true,
      macHealth: "healthy",
      macOnline: true,
      macStatus: "listed",
      models: fixtureModels,
    }),
});
