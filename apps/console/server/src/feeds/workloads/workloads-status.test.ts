import { assert, it } from "@effect/vitest";
import { StatefulSet } from "@homelab/domain/statefulset";

import { combined } from "./workloads-status.ts";

const statuses = {
  deployments: "live",
  pods: "live",
  replicaSets: "live",
  statefulSets: "reconnecting",
} as const;

it.prop(
  "statefulSets shown unconfirmed stop the feed reading live",
  [StatefulSet],
  ([set]) => {
    assert.strictEqual(combined(statuses, new Map()), "live");
    assert.strictEqual(
      combined(statuses, new Map([[set.name, set]])),
      "reconnecting"
    );
  }
);
