import { EmailFeedback, ModelsRpcs } from "@homelab/api/models";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ModelsClient } from "./training-client.ts";

export class SaveEmailFeedback extends UiRpc.CommandService<SaveEmailFeedback>()(
  "models/Feedback",
  {
    args: EmailFeedback.fields,
    client: ModelsClient,
    clientError: RpcClientError.RpcClientError,
    group: ModelsRpcs,
    request: (payload) => ({ payload }),
    tag: "SaveEmailFeedback",
  }
) {}
