// Every workload kind through the shared list-and-watch over a real socket:
// the snapshot and both live events pass through that kind's own decoder,
// and each case pins a field the pages read so a silently wrong projection
// cannot pass.
import { assert } from "vitest";

import { cronJobSpec } from "../../src/kinds/cronjob.ts";
import { daemonSetSpec } from "../../src/kinds/daemonset.ts";
import { deploymentSpec } from "../../src/kinds/deployment.ts";
import { jobSpec } from "../../src/kinds/job.ts";
import { podSpec } from "../../src/kinds/pod.ts";
import { replicaSetSpec } from "../../src/kinds/replicaset.ts";
import { statefulSetSpec } from "../../src/kinds/statefulset.ts";
import {
  CRONJOB,
  DAEMONSET,
  DEPLOYMENT,
  JOB,
  POD,
  REPLICASET,
  STATEFULSET,
} from "./fixtures.ts";
import { itKind } from "./harness.ts";

itKind(
  "cronjobs: the schedule survives the watch",
  cronJobSpec,
  CRONJOB,
  (cronJob) => {
    assert.equal(cronJob.metadata.name, "factory-orchestrator");
    assert.equal(cronJob.spec.schedule, "*/10 * * * *");
  }
);

itKind(
  "daemonsets: the update strategy survives the watch",
  daemonSetSpec,
  DAEMONSET,
  (daemonSet) => {
    assert.equal(daemonSet.metadata.name, "kube-proxy");
    assert.equal(daemonSet.spec.updateStrategy.type, "RollingUpdate");
  }
);

itKind(
  "deployments: the desired count and image survive the watch",
  deploymentSpec,
  DEPLOYMENT,
  (deployment) => {
    assert.equal(deployment.name, "console");
    assert.equal(deployment.desiredReplicas, 2);
    assert.deepEqual(deployment.images, ["console:latest"]);
    assert.equal(deployment.strategy, "RollingUpdate");
  }
);

itKind(
  "jobs: an ad-hoc run has no owner and is not suspended",
  jobSpec,
  JOB,
  (job) => {
    assert.equal(job.name, "factory-worker");
    assert.equal(job.owner, null);
    assert.isFalse(job.suspend);
    assert.deepEqual(job.images, ["worker:latest"]);
  }
);

itKind(
  "pods: a running container keeps its ready state",
  podSpec,
  POD,
  (pod) => {
    assert.equal(pod.name, "worker-x");
    assert.equal(pod.phase, "Running");
    assert.equal(pod.nodeName, null);
    assert.isTrue(pod.containers[0]?.ready);
  }
);

itKind(
  "replicasets: the selector and default replica count survive the watch",
  replicaSetSpec,
  REPLICASET,
  (replicaSet) => {
    assert.equal(replicaSet.name, "console-7d9c8f6b5");
    assert.equal(replicaSet.desiredReplicas, 1);
    assert.equal(replicaSet.owner, null);
    assert.deepEqual(replicaSet.selector.matchLabels, { app: "console" });
  }
);

itKind(
  "statefulsets: the steady-state defaults survive the watch",
  statefulSetSpec,
  STATEFULSET,
  (statefulSet) => {
    assert.equal(statefulSet.name, "hermes");
    assert.equal(statefulSet.replicas, 1);
    assert.equal(statefulSet.podManagementPolicy, "OrderedReady");
    assert.equal(statefulSet.currentRevision, null);
  }
);
