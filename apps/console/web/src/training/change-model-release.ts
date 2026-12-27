import { ModelsRpcs } from "@homelab/api/models";
import { ReleaseChange } from "@homelab/api/training";
import type { ReleaseResult } from "@homelab/api/training";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { GetTraining } from "./get-training.ts";
import { ModelsClient } from "./training-client.ts";

export const releaseNotices: Record<ReleaseResult, string> = {
  applied: "Release change applied.",
  "confirmation-required": "Confirm the release change before applying it.",
  conflict: "The serving version changed. Review the current one and retry.",
  forbidden: "You do not have permission to change releases.",
  "health-failed":
    "The classifier failed verification and restoration could not be verified. Check serving before retrying.",
  "not-eligible": "That run can’t be released.",
  "rolled-back":
    "The change failed verification. The previous serving version was restored.",
  "serving-unavailable":
    "Release control is unavailable. Check the controller and serving health.",
  "stale-evidence":
    "Reconciliation evidence is not current. Wait for a successful sync.",
  unconfigured: "No training run source is connected.",
};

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
