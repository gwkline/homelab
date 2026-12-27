import {
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
} from "@homelab/domain/knowledge";

import type { IngestVersionRequest } from "../../knowledge/server/ingest/contract.ts";
import type { SearchRequest } from "../../knowledge/server/retrieval/contract.ts";
import type { KnowledgeConfig } from "./config.ts";
import { fetchJson, probe } from "./http-client.ts";

export type { IngestVersionRequest } from "../../knowledge/server/ingest/contract.ts";

export const createKnowledgeClient = (config: KnowledgeConfig) => {
  const headers = {
    authorization: `Bearer ${config.knowledgeToken}`,
    "content-type": "application/json",
  };
  return {
    ingest: (body: IngestVersionRequest) =>
      fetchJson(
        `${config.knowledgeBaseUrl}/v1/ingest/version`,
        { body: JSON.stringify(body), headers, method: "POST" },
        config.timeoutMs,
        KnowledgeIngestJob
      ),
    ready: () => probe(`${config.knowledgeBaseUrl}/readyz`, config.timeoutMs),
    search: (body: SearchRequest) =>
      fetchJson(
        `${config.knowledgeBaseUrl}/v1/search`,
        { body: JSON.stringify(body), headers, method: "POST" },
        config.timeoutMs,
        KnowledgeSearchResponse
      ),
  };
};
