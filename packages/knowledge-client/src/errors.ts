import { Data, Schema } from "effect";

// Every way the knowledge boundary can fail, kept apart because a caller
// reacts differently to each: config is a deployment gap, invalid-request
// is a caller bug caught before the wire, network never reached the API,
// timeout waited too long, http is a refusal carrying its status, and
// decode means the answer broke the contract.
export const KnowledgeClientErrorKind = Schema.Literals([
  "config",
  "invalid-request",
  "network",
  "timeout",
  "http",
  "decode",
]);
export type KnowledgeClientErrorKind = typeof KnowledgeClientErrorKind.Type;

// Messages are fixed strings and a status code: never the bearer token or
// a response body, so a caller can surface the message without leaking.
export class KnowledgeClientError extends Data.TaggedError(
  "KnowledgeClientError"
)<{
  readonly kind: KnowledgeClientErrorKind;
  readonly message: string;
  readonly status: number;
}> {}

export const knowledgeClientError = (
  kind: KnowledgeClientErrorKind,
  message: string,
  status = 0
): KnowledgeClientError => new KnowledgeClientError({ kind, message, status });
