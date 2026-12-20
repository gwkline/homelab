import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

// Raw Photos logs can include private filenames and account details.
export const podLogsRestricted = (namespace: string | undefined): boolean =>
  namespace === "photos";

export const PodLogLine = Schema.Struct({
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  line: Schema.String,
});
export type PodLogLine = typeof PodLogLine.Type;

export const PodLogsWatch = Schema.Struct({
  containerRestarts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lines: Schema.Array(PodLogLine),
  podUid: Schema.String,
  status: Schema.Literals([
    "live",
    "stale",
    "denied",
    "previous-missing",
    "unavailable",
  ]),
});
export type PodLogsWatch = typeof PodLogsWatch.Type;

export const PodLogsRpcs = RpcGroup.make(
  Rpc.make("WatchPodLogs", {
    payload: {
      container: Schema.String,
      containerRestarts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      follow: Schema.Boolean,
      name: Schema.String,
      namespace: Schema.String,
      podUid: Schema.String,
      previous: Schema.Boolean,
      tailLines: Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(200)
      ),
    },
    stream: true,
    success: PodLogsWatch,
  })
);
