import { Option, Schema } from "effect";

const UsageTrend = Schema.Struct({
  cpu: Schema.optional(Schema.Array(Schema.Struct({ value: Schema.Number }))),
});
const RpcChunk = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({ usageTrend: Schema.optional(UsageTrend) })
  ),
});
const decodeRpcChunk = Schema.decodeUnknownOption(RpcChunk);

export const decodeCpuTrend = (
  frame: string
): readonly number[] | undefined => {
  let parsed: unknown;
  // slop: malformed WebSocket text is ignored at this browser protocol boundary
  try {
    parsed = JSON.parse(frame);
  } catch {
    // WebSocket text frames also include protocol messages without chart data.
    return undefined;
  }
  const chunk = Option.getOrUndefined(decodeRpcChunk(parsed));
  return chunk?.values[0]?.usageTrend?.cpu?.map(({ value }) => value);
};
