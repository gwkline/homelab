import { ModelsRpcs } from "@homelab/api/models";
import { ReleaseChange } from "@homelab/api/training";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { GetTraining } from "./get-training.ts";
import { ModelsClient } from "./training-client.ts";

export class ChangeModelRelease extends UiRpc.CommandService<ChangeModelRelease>()(
  "models/Release",
  {
    args: ReleaseChange.fields,
    client: ModelsClient,
    clientError: RpcClientError.RpcClientError,
    group: ModelsRpcs,
    invalidates: () => [GetTraining.entry({})],
    request: (payload) => ({ payload }),
    tag: "ChangeModelRelease",
  }
) {}
