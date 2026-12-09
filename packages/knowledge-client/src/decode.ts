import { Effect, Schema } from "effect";

import type { KnowledgeClientError } from "./errors.ts";
import { knowledgeClientError } from "./errors.ts";
import {
  KnowledgeRecordId,
  KnowledgeSearchRequest,
} from "./knowledge-client.ts";

// The request and identifier half of the boundary. Responses decode from
// the wire in live.ts; these helpers prove what a caller hands the client
// before it builds a URL or a body.
export const decodeRecordId = (
  value: string
): Effect.Effect<string, KnowledgeClientError> =>
  Schema.decodeEffect(KnowledgeRecordId)(value).pipe(
    Effect.mapError(() =>
      knowledgeClientError(
        "invalid-request",
        "the knowledge record id is not valid"
      )
    )
  );

export const decodeSearchRequest = (
  request: KnowledgeSearchRequest
): Effect.Effect<KnowledgeSearchRequest, KnowledgeClientError> =>
  Schema.decodeEffect(KnowledgeSearchRequest)(request).pipe(
    Effect.mapError(() =>
      knowledgeClientError(
        "invalid-request",
        "the knowledge search request is not valid"
      )
    )
  );
