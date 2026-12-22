import { ActionError } from "@homelab/api/actions";
import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Schema } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { KnowledgeClient } from "./knowledge-client.ts";

export class ListKnowledgeSources extends UiRpc.QueryService<ListKnowledgeSources>()(
  "knowledge/ListSources",
  {
    client: KnowledgeClient,
    clientError: Schema.Union([ActionError, RpcClientError.RpcClientError]),
    group: KnowledgeRpcs,
    persist: false,
    refetchInterval: "8 seconds",
    staleTime: "0 seconds",
    tag: "ListKnowledgeSources",
  }
) {}
