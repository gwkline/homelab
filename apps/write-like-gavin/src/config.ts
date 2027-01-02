import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { Schema } from "effect";

export const Namespace = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)
);
export const TopK = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(50)
);
export const DEFAULT_NAMESPACE = "style-corpus";

const isToken = (token: string | undefined): token is string =>
  !!token && /^[!-~]+$/u.test(token);

const requiredToken = (env: NodeJS.ProcessEnv, name: string): string => {
  const file = env[`${name}_FILE`];
  let token: string | undefined;
  try {
    token = (
      env[name] ?? (file ? readFileSync(file, "utf-8") : undefined)
    )?.trim();
  } catch {
    throw new Error(`Cannot read ${name}_FILE`);
  }
  if (!isToken(token)) {
    throw new Error(`Set a valid ${name} or ${name}_FILE`);
  }
  return token;
};

const rewriteTokenReader = (env: NodeJS.ProcessEnv) => {
  const file = env["WRITE_LIKE_GAVIN_TOKEN_FILE"];
  if (file === undefined) {
    const token = requiredToken(env, "WRITE_LIKE_GAVIN_TOKEN");
    return () => Promise.resolve(token);
  }
  // @effect-diagnostics-next-line asyncFunction:off -- Native filesystem reader
  return async () => {
    try {
      const content = await readFile(file, "utf-8");
      const token = content.trim();
      return isToken(token) ? token : null;
    } catch {
      return null;
    }
  };
};

const number = (
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  max: number
): number => {
  const value = env[name] === undefined ? fallback : Number(env[name]);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
};

const origin = (input: string, name: string): string => {
  const url = URL.parse(input);
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`Invalid ${name}: expected an HTTP(S) origin`);
  }
  return url.origin;
};

export const loadKnowledgeConfig = (env: NodeJS.ProcessEnv = process.env) => {
  const namespace = env["STYLE_CORPUS_NAMESPACE"] ?? DEFAULT_NAMESPACE;
  if (!Schema.is(Namespace)(namespace)) {
    throw new Error("Invalid STYLE_CORPUS_NAMESPACE");
  }
  return {
    knowledgeBaseUrl: origin(
      env["KNOWLEDGE_BASE_URL"] ??
        "http://knowledge-retrieval-http.agents.svc:3000",
      "KNOWLEDGE_BASE_URL"
    ),
    knowledgeToken: requiredToken(env, "KNOWLEDGE_API_TOKEN"),
    namespace,
    timeoutMs: number(env, "REQUEST_TIMEOUT_MS", 15_000, 300_000),
  };
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => {
  const model = (env["CHAT_MODEL_NAME"] ?? "gavin-voice").trim();
  if (!model) {
    throw new Error("Invalid CHAT_MODEL_NAME");
  }
  return {
    ...loadKnowledgeConfig(env),
    chatBaseUrl: origin(
      env["CHAT_MODEL_BASE_URL"] ??
        "http://chat-model.agents.svc.cluster.local:8080",
      "CHAT_MODEL_BASE_URL"
    ),
    defaultTopK: number(env, "DEFAULT_TOP_K", 5, 50),
    model,
    port: number(env, "PORT", 3000, 65_535),
    readToken: rewriteTokenReader(env),
  };
};

// Both arms default to loopback: the synthetic A/B runs against local models
// only, with no Knowledge service or bearer.
export const loadSyntheticConfig = (env: NodeJS.ProcessEnv = process.env) => ({
  chatBaseUrl: origin(
    env["CHAT_MODEL_BASE_URL"] ?? "http://127.0.0.1:8080",
    "CHAT_MODEL_BASE_URL"
  ),
  defaultTopK: number(env, "DEFAULT_TOP_K", 5, 50),
  finetuneBaseUrl: origin(
    env["FINETUNE_BASE_URL"] ?? "http://127.0.0.1:8931",
    "FINETUNE_BASE_URL"
  ),
  model: env["CHAT_MODEL_NAME"]?.trim() || "qwen3:8b",
  namespace: "synthetic-style",
  timeoutMs: number(env, "REQUEST_TIMEOUT_MS", 120_000, 300_000),
});

export type SyntheticConfig = ReturnType<typeof loadSyntheticConfig>;
export type KnowledgeConfig = ReturnType<typeof loadKnowledgeConfig>;
export type AppConfig = ReturnType<typeof loadConfig>;
