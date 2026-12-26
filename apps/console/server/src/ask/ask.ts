import type { AskInput, AskResult } from "@homelab/api/ask";
import { AskRpcs } from "@homelab/api/ask";
import { Effect } from "effect";

import { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import { LogSearchService } from "../logs/log-search.ts";
import { MachinesState } from "../machines-state.ts";
import { ModelInference } from "../model-inference.ts";
import { gatherEvidence, searchKnowledgeEvidence } from "./ask-evidence.ts";
import { AskModel } from "./model.ts";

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
        const context = isCasualTurn(query, history)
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
        const { canSearchKnowledge, proposals } = context;
        let { coverage, evidence } = context;
        const searchKnowledge = Effect.fnUntraced(function* (terms: string) {
          const result = yield* searchKnowledgeEvidence(terms, knowledgeSearch);
          if (result.available && result.evidence.length === 0) {
            return { coverage, evidence: modelEvidence(evidence) };
          }
          coverage = coverage.map((item) =>
            item.startsWith("Knowledge:") ? result.coverage : item
          );
          evidence = [
            ...result.evidence,
            ...evidence.filter(({ kind }) => kind !== "knowledge"),
          ];
          return { coverage, evidence: modelEvidence(evidence) };
        });
        const answered = yield* model.ask(
          {
            coverage,
            evidence: modelEvidence(evidence),
            history,
            proposals: proposals.map(({ id, target }) => ({ id, target })),
            question: query,
            ...(canSearchKnowledge ? { searchKnowledge } : {}),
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
