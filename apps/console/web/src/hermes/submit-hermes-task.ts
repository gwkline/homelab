import { ActionRpcs, StartHermesTask } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "../actions-client.ts";
import { ListActionAudit } from "../list-action-audit.ts";
import { ListHermesRuns } from "./hermes-rpc.ts";

export class SubmitHermesTask extends UiRpc.CommandService<SubmitHermesTask>()(
  "actions/StartHermesTask",
  {
    args: StartHermesTask.fields,
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    invalidates: () => [ListHermesRuns.entry({}), ListActionAudit.entry({})],
    request: (payload) => ({ payload }),
    tag: "StartHermesTask",
  }
) {}

export const HermesServices = Layer.merge(
  ListHermesRuns.layer,
  SubmitHermesTask.layer
).pipe(Layer.provide(ActionClientLive));
