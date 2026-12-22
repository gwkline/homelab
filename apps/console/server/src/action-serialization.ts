import { Predicate } from "effect";
import type { RpcSerialization } from "effect/rpc";

// Only HTTP request headers may supply identity, not RPC-frame headers.
export const withoutFrameHeaders = (
  serialization: RpcSerialization.RpcSerialization["Service"]
) => ({
  ...serialization,
  makeUnsafe: () => {
    const parser = serialization.makeUnsafe();
    return {
      ...parser,
      decode: (data: string | Uint8Array) =>
        parser
          .decode(data)
          .map((entry) =>
            Predicate.isObject(entry) &&
            Predicate.hasProperty(entry, "_tag") &&
            entry._tag === "Request"
              ? { ...entry, headers: [] }
              : entry
          ),
    };
  },
});
