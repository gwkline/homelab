import { ActionRpcs } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";

export class ListActionAudit extends UiRpc.QueryService<ListActionAudit>()(
  "actions/ListActionAudit",
  {
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    staleTime: "0 seconds",
    tag: "ListActionAudit",
  }
) {}

export const AuditQueries = ListActionAudit.layer.pipe(
  Layer.provide(ActionClientLive)
);
