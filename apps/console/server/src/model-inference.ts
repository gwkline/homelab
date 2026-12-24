import { appendFile } from "node:fs/promises";

import type { AskInput } from "@homelab/api/ask";
import type {
  EmailFeedback,
  EmailInput,
  ModelCard,
  ModelHealth,
  VoiceInput,
} from "@homelab/api/models";
import { EmailPrediction } from "@homelab/api/models";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";

import type { Endpoint, ModelConfig } from "./model-config.ts";
import { modelConfig } from "./model-config.ts";
import { readModelResponse } from "./model-response.ts";

const metadata = Schema.Struct({
  inference_device: Schema.optional(Schema.String),
  model_version: Schema.optional(Schema.String),
});
const completion = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })
  ),
});
const decodeMetadata = Schema.decodeUnknownOption(metadata);
const decodePrediction = Schema.decodeUnknownOption(EmailPrediction);
const decodeCompletion = Schema.decodeUnknownOption(completion);

const target = (base: string, path: string) => {
  if (!URL.canParse(base)) {
    return null;
  }
  const url = new URL(base);
  return (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    url.pathname === "/"
    ? new URL(path, url)
    : null;
};

const unconfigured = { _tag: "unconfigured" } as const;
const unreachable = { _tag: "unreachable" } as const;

type Upstream =
  | typeof unconfigured
  | typeof unreachable
  | { readonly _tag: "available"; readonly data: unknown };

const upstream = (
  base: string,
  path: string,
  send: typeof fetch,
  body?: object,
  timeout = 5000
): Effect.Effect<Upstream> => {
  const url = target(base, path);
  if (url === null) {
    return Effect.succeed(unconfigured);
  }
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      catch: () => unreachable,
      try: (signal) =>
        send(url, {
          ...(encoded === undefined
            ? {}
            : {
                body: encoded,
                headers: { "content-type": "application/json" },
                method: "POST",
              }),
          redirect: "error",
          signal,
        }),
    });
    if (path === "/health" || !response.ok) {
      yield* Effect.tryPromise({
        catch: () => unreachable,
        try: () => response.body?.cancel() ?? Promise.resolve(),
      });
      return response.ok
        ? ({ _tag: "available", data: null } as const)
        : unreachable;
    }
    if (response.body === null) {
      return unreachable;
    }
    const data = yield* readModelResponse(response.body);
    return { _tag: "available", data } as const;
  }).pipe(
    Effect.timeout(timeout),
    Effect.orElseSucceed(() => unreachable)
  );
};

const voiceHealth = (
  current: typeof ModelHealth.Type,
  classic: typeof ModelHealth.Type
) => {
  if (current === classic) {
    return current;
  }
  return current === "ready" || classic === "ready"
    ? "degraded"
    : "unreachable";
};

const cardFor = (
  id: typeof ModelCard.Type.id,
  endpoint: Endpoint,
  path: string,
  send: typeof fetch
) =>
  upstream(endpoint.base, path, send).pipe(
    Effect.map((status): typeof ModelCard.Type => {
      const info =
        status._tag === "available" ? decodeMetadata(status.data) : undefined;
      const live = info?._tag === "Some" ? info.value : undefined;
      return {
        device: (live?.inference_device ?? endpoint.device) || null,
        health: status._tag === "available" ? "ready" : status._tag,
        id,
        version: (live?.model_version ?? endpoint.version) || null,
      };
    })
  );

const voiceModels = [
  { id: "gavin-voice", label: "Gavin Voice · Current", register: "current" },
  {
    id: "gavin-voice-classic",
    label: "Gavin Voice · Classic",
    register: "classic",
  },
] as const;

const classicPrompt = (text: string) =>
  /^It['’]s \d{4}\./iu.test(text.trimStart()) ? text : `It's 2014. ${text}`;

export const makeModelInference = (
  config: ModelConfig,
  send = fetch,
  append = appendFile
) => {
  const feedbackLock = Semaphore.makeUnsafe(1);
  const completeVoice = (
    register: "current" | "classic",
    messages: readonly { readonly content: string; readonly role: string }[]
  ) =>
    upstream(
      config[register].base,
      "/v1/chat/completions",
      send,
      { max_tokens: 500, messages, stream: false },
      60_000
    ).pipe(
      Effect.map((result) => {
        if (result._tag !== "available") {
          return result;
        }
        const draft = decodeCompletion(result.data);
        const text =
          draft._tag === "Some"
            ? draft.value.choices[0]?.message.content.trim()
            : undefined;
        return text
          ? ({ _tag: "available", text: text.slice(0, 4000) } as const)
          : unreachable;
      })
    );
  return {
    chat: ({ history, model, question }: AskInput) => {
      const option = voiceModels.find(({ id }) => id === model);
      const messages = [...history, { role: "user", text: question }] as const;
      return option === undefined
        ? Effect.succeed(unconfigured)
        : completeVoice(
            option.register,
            messages.map(({ role, text }) => ({
              content:
                option.register === "classic" && role === "user"
                  ? classicPrompt(text)
                  : text,
              role,
            }))
          );
    },
    classify: (email: EmailInput) =>
      upstream(config.email.base, "/predict", send, email, 20_000).pipe(
        Effect.map((result) => {
          if (result._tag !== "available") {
            return result;
          }
          const value = decodePrediction(result.data);
          return value._tag === "Some"
            ? ({ _tag: "available", prediction: value.value } as const)
            : unreachable;
        })
      ),
    generate: (input: VoiceInput) => {
      const registers =
        input.mode === "compare"
          ? (["current", "classic"] as const)
          : [input.mode];
      return Effect.forEach(
        registers,
        (register) =>
          completeVoice(register, [
            {
              content:
                register === "classic"
                  ? `It's ${input.year}. ${input.prompt}`
                  : input.prompt,
              role: "user",
            },
          ]).pipe(Effect.map((result) => ({ register, result }))),
        { concurrency: 2 }
      );
    },
    list: Effect.all(
      [
        cardFor("email-classifier", config.email, "/readyz", send),
        cardFor("gavin-voice", config.current, "/health", send),
        cardFor("gavin-voice", config.classic, "/health", send),
      ],
      { concurrency: 3 }
    ).pipe(
      Effect.map(([email, current, classic]) => ({
        cards: [
          email,
          {
            ...current,
            device: current.device ?? classic.device,
            health: voiceHealth(current.health, classic.health),
            version:
              [current.version, classic.version].filter(Boolean).join(" / ") ||
              null,
          },
        ],
        feedbackEnabled: config.feedbackPath !== "",
      }))
    ),
    saveFeedback: (feedback: EmailFeedback) => {
      if (feedback.predictedLabel === feedback.correctLabel) {
        return Effect.succeed("invalid" as const);
      }
      if (config.feedbackPath === "") {
        return Effect.succeed("unconfigured" as const);
      }
      const line = JSON.stringify({
        ...feedback.email,
        label: feedback.correctLabel,
        predicted_label: feedback.predictedLabel,
      });
      return Effect.tryPromise({
        catch: () => "unreachable" as const,
        try: () =>
          append(config.feedbackPath, `${line}\n`, {
            encoding: "utf-8",
            mode: 0o600,
          }),
      }).pipe(
        feedbackLock.withPermit,
        Effect.as("saved" as const),
        Effect.orElseSucceed(() => "unreachable" as const)
      );
    },
    voiceOptions: voiceModels.flatMap(({ id, label, register }) =>
      target(config[register].base, "/v1/chat/completions") === null
        ? []
        : [{ id, label, source: "voice" as const }]
    ),
  };
};

export class ModelInference extends Context.Service<
  ModelInference,
  ReturnType<typeof makeModelInference>
>()("console/ModelInference") {}

export const ModelInferenceLive = Layer.effect(
  ModelInference,
  Effect.map(modelConfig, (config) => makeModelInference(config))
);
