// The completeness guard: this file imports every kind the package ships,
// so registering one without adding it to the suite fails here. Each spec
// must also answer under the path the live list-and-watch uses.
import { it as vitestIt, assert } from "vitest";

import { cronJobSpec } from "../../src/kinds/cronjob.ts";
import { daemonSetSpec } from "../../src/kinds/daemonset.ts";
import { deploymentSpec } from "../../src/kinds/deployment.ts";
import { eventSpec } from "../../src/kinds/event.ts";
import { ingressSpec } from "../../src/kinds/ingress.ts";
import { jobSpec } from "../../src/kinds/job.ts";
import { namespaceSpec } from "../../src/kinds/namespace.ts";
import { networkPolicySpec } from "../../src/kinds/networkpolicy.ts";
import { nodeKind } from "../../src/kinds/node.ts";
import { podSpec } from "../../src/kinds/pod.ts";
import { persistentVolumeSpec } from "../../src/kinds/pv.ts";
import { pvcSpec } from "../../src/kinds/pvc.ts";
import { replicaSetSpec } from "../../src/kinds/replicaset.ts";
import { serviceSpec } from "../../src/kinds/service.ts";
import { statefulSetSpec } from "../../src/kinds/statefulset.ts";
import { kindFor, registeredKinds } from "../../src/registry.ts";

const SPECS = [
  cronJobSpec,
  daemonSetSpec,
  deploymentSpec,
  eventSpec,
  ingressSpec,
  jobSpec,
  namespaceSpec,
  networkPolicySpec,
  nodeKind,
  podSpec,
  persistentVolumeSpec,
  pvcSpec,
  replicaSetSpec,
  serviceSpec,
  statefulSetSpec,
];

vitestIt("every shipped kind is registered under its own path", () => {
  assert.deepEqual(
    [...registeredKinds()].toSorted(),
    SPECS.map((spec) => spec.name).toSorted()
  );
  for (const spec of SPECS) {
    assert.equal(kindFor(spec.name)?.path, spec.path);
  }
});

vitestIt("this suite covers every registered kind", () => {
  assert.equal(SPECS.length, 15);
  assert.equal(new Set(SPECS.map((spec) => spec.name)).size, 15);
});
