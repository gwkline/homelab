import { KnowledgeClientError } from "@homelab/knowledge-client/errors";
import { KnowledgeClientLive } from "@homelab/knowledge-client/live";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import type { FakeKnowledge } from "./fake-server.ts";

export const TOKEN = "knowledge-test-token";

interface SessionConfig {
  readonly configured?: boolean;
  readonly timeoutMs?: number;
}

export const session = (api: FakeKnowledge, config: SessionConfig = {}) => {
  const env: Record<string, string> = {
    ...(config.configured === false
      ? {}
      : {
          KNOWLEDGE_API_BASE: `http://127.0.0.1:${api.port}`,
          KNOWLEDGE_API_TOKEN: TOKEN,
        }),
    KNOWLEDGE_TIMEOUT_MS: String(config.timeoutMs ?? 5000),
  };
  return KnowledgeClientLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord(env)
      )
    )
  );
};

export const firstKnowledgeError = <A>(
  effect: Effect.Effect<A, KnowledgeClientError>
): Effect.Effect<KnowledgeClientError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof KnowledgeClientError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed failure"));
  });
