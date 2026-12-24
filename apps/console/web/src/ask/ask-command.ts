import { AskInput, AskRpcs } from "@homelab/api/ask";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { AskClient, AskClientLive } from "./ask-client.ts";
import { AskModelStatus } from "./ask-model-status.ts";
import { AskModels } from "./ask-models.ts";

export class AskHomelab extends UiRpc.CommandService<AskHomelab>()(
  "ask/AskHomelab",
  {
    args: AskInput.fields,
    client: AskClient,
    clientError: RpcClientError.RpcClientError,
    group: AskRpcs,
    request: (payload) => ({ payload }),
    tag: "AskHomelab",
  }
) {}

export const AskServices = Layer.mergeAll(
  AskHomelab.layer,
  AskModelStatus.layer,
  AskModels.layer
).pipe(Layer.provide(AskClientLive));
