import type { ActionError, HermesRun } from "@homelab/api/actions";
import { Cause, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { RpcClientError } from "effect/rpc";
import type { UiRpc } from "effect/ui";

import { readQuery } from "../data/reading.ts";

export const readHermesHistory = (
  result: AsyncResult.AsyncResult<
    readonly HermesRun[],
    ActionError | RpcClientError.RpcClientError | UiRpc.UiRpcError
  >
) => {
  if (AsyncResult.isFailure(result)) {
    const error = Option.getOrNull(Cause.findErrorOption(result.cause));
    if (error?._tag === "ActionError" && error.code === "forbidden") {
      return { rows: [], state: "denied" } as const;
    }
  }
  const { data, state } = readQuery(result);
  return { rows: data ?? [], state };
};
