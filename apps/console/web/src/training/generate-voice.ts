import { ModelsRpcs, VoiceInput } from "@homelab/api/models";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ModelsClient } from "./training-client.ts";

export class GenerateVoice extends UiRpc.CommandService<GenerateVoice>()(
  "models/Generate",
  {
    args: VoiceInput.fields,
    client: ModelsClient,
    clientError: RpcClientError.RpcClientError,
    group: ModelsRpcs,
    request: (payload) => ({ payload }),
    tag: "GenerateVoice",
  }
) {}
