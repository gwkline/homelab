import { KnowledgeRpcs } from "@homelab/api/knowledge";
import type { KnowledgeIngestJob } from "@homelab/domain/knowledge";
import { UiRpc } from "effect/ui";

import { KnowledgeClient } from "./knowledge-client.ts";

export const isActiveJob = (status: KnowledgeIngestJob["status"]) =>
  status === "pending" || status === "running" || status === "retryable";

export class GetKnowledgeJob extends UiRpc.QueryService<GetKnowledgeJob>()(
  "knowledge/GetJob",
  {
    client: KnowledgeClient,
    group: KnowledgeRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: (result) =>
      result._tag === "Failure" ||
      result.value._tag === "unavailable" ||
      (result.value._tag === "available" &&
        isActiveJob(result.value.job.status))
        ? "2 seconds"
        : undefined,
    staleTime: "0 seconds",
    tag: "GetKnowledgeJob",
  }
) {}
