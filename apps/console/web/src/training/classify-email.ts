import { EmailInput, ModelsRpcs } from "@homelab/api/models";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ModelsClient } from "./training-client.ts";

export class ClassifyEmail extends UiRpc.CommandService<ClassifyEmail>()(
  "models/Classify",
  {
    args: EmailInput.fields,
    client: ModelsClient,
    clientError: RpcClientError.RpcClientError,
    group: ModelsRpcs,
    request: (payload) => ({ payload }),
    tag: "ClassifyEmail",
  }
) {}
