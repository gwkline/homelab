import { Layer } from "effect";

import { CredentialSyncQueries } from "../credentials/credential-sync-queries.ts";
import { PodsQueries } from "../pods/queries.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";

export const IssuesQueries = Layer.mergeAll(
  // The issues page consumes the same persistent collection stream as Pods.
  PodsQueries,
  CredentialSyncQueries,
  WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
);
