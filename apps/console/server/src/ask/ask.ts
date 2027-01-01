import type { AskInput, AskResult } from "@homelab/api/ask";
import { AskRpcs } from "@homelab/api/ask";
import { Config, Duration, Effect, Option, Schema } from "effect";

import { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import { LogSearchService } from "../logs/log-search.ts";
import { MachinesState } from "../machines-state.ts";
import { ModelInference } from "../model-inference.ts";
import { gatherEvidence } from "./ask-evidence.ts";
import { connectExecutor } from "./executor-mcp.ts";
import { adaptExecutorTools, parseAllowlist } from "./executor-tools.ts";
import { AskModel } from "./model.ts";
import type { KnowledgeState } from "./search-knowledge-tool.ts";
import { searchKnowledgeTool } from "./search-knowledge-tool.ts";
import type { AgentTool } from "./tool.ts";

const greeting =
  /^(?:hi|hey|hello|yo|sup|what(?:'s|s)? up)(?: (?:there|everyone|friend|dude|man|bro|bitch?|how are you))?$/u;
const acknowledgment =
  /^(?:nah|nope|yeah|yep|yes|no|ok|okay|lol|lmao|bruh|thanks|thank you|all good|got it|never mind)$/u;
const casualCorrection =
  /^(?:(?:nah|nope|bruh) )?i (?:mean|said) (?<phrase>.+)$/u;

const casualKind = (query: string) => {
  const message = query
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/[.!?]+$/u, "")
    .replaceAll(/[\s,]+/gu, " ")
    .trim();
  const correction = casualCorrection.exec(message)?.groups?.phrase;
  const phrase = correction ?? message;
  if (
    greeting.test(phrase) ||
    (correction !== undefined &&
      (acknowledgment.test(phrase) ||
        /^(?:just saying hi|bitch?)$/u.test(phrase)))
  ) {
    return "casual";
  }
  return acknowledgment.test(phrase) ? "acknowledgment" : "other";
};

const isCasualTurn = (query: string, history: AskInput["history"]) => {
  const kind = casualKind(query);
  if (kind !== "acknowledgment") {
    return kind === "casual";
  }
  const previous = history.findLast(
    ({ role, text }) => role === "user" && casualKind(text) !== "acknowledgment"
  );
  return previous === undefined || casualKind(previous.text) === "casual";
};

const modelEvidence = (
  evidence: readonly {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
  }[]
) => evidence.map(({ id, label, summary }) => ({ id, label, summary }));

const positiveSeconds = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1)
);

const executorTools = Effect.fnUntraced(function* () {
  const url = yield* Config.String("EXECUTOR_MCP_URL").pipe(
    Config.withDefault("")
  );
  const clientId = yield* Config.String("EXECUTOR_CLIENT_ID").pipe(
    Config.withDefault("console")
  );
  const token = yield* Config.Redacted("EXECUTOR_CLIENT_TOKEN").pipe(
    Config.option
  );
  const allow = yield* Config.String("CONSOLE_ASK_EXECUTOR_TOOLS").pipe(
    Config.withDefault("")
  );
  const mutating = yield* Config.Boolean("CONSOLE_ASK_MUTATING_TOOLS").pipe(
    Config.withDefault(false)
  );
  const timeout = yield* Config.schema(
    positiveSeconds,
    "CONSOLE_ASK_TOOL_TIMEOUT_SECONDS"
  ).pipe(Config.withDefault(20));
  if (url.trim() === "" || Option.isNone(token) || allow.trim() === "") {
    return [] as const;
  }
  const client = yield* connectExecutor({
    clientId,
    token: token.value,
    url,
  });
  if (client === null) {
    return [] as const;
  }
  const listed = yield* client.list();
  return adaptExecutorTools(
    listed,
    client,
    parseAllowlist(allow),
    { allowMutating: mutating },
    Duration.seconds(timeout)
  );
});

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
        const casual = isCasualTurn(query, history);
        const context = casual
          ? {
              canSearchKnowledge: false,
              coverage: [],
              evidence: [],
              proposals: [],
            }
          : yield* gatherEvidence(query, history, {
              knowledgeSearch,
              logSearch,
              state,
            });
        const knowledge: KnowledgeState = {
          coverage: [...context.coverage],
          evidence: [...context.evidence],
        };
        const tools: AgentTool[] = [];
        if (!casual && context.canSearchKnowledge) {
          tools.push(searchKnowledgeTool(knowledgeSearch, knowledge));
        }
        if (!casual) {
          tools.push(
            ...(yield* executorTools().pipe(Effect.orElseSucceed(() => [])))
          );
        }
        const answered = yield* model.ask(
          {
            coverage: knowledge.coverage,
            evidence: modelEvidence(knowledge.evidence),
            history,
            proposals: context.proposals.map(({ id, target }) => ({
              id,
              target,
            })),
            question: query,
            tools,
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
          coverage: knowledge.coverage,
          evidence: knowledge.evidence.filter(({ id }) => cited.has(id)),
          model: answered.model,
          proposal:
            context.proposals.find(({ id }) => id === reply.proposal)?.action ??
            null,
          source: answered.source,
          steps: answered.steps ?? [],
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
