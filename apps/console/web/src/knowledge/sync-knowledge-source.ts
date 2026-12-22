import { ActionError } from "@homelab/api/actions";
import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Schema } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ListActionAudit } from "../list-action-audit.ts";
import { KnowledgeClient } from "./knowledge-client.ts";
import { ListKnowledgeSources } from "./list-knowledge-sources.ts";

export class SyncKnowledgeSource extends UiRpc.CommandService<SyncKnowledgeSource>()(
  "knowledge/SyncSource",
  {
    client: KnowledgeClient,
    clientError: Schema.Union([ActionError, RpcClientError.RpcClientError]),
    group: KnowledgeRpcs,
    invalidates: () => [
      ListKnowledgeSources.entry({}),
      ListActionAudit.entry({}),
    ],
    tag: "SyncKnowledgeSource",
  }
) {}
