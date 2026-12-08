// The dev/fixture entry: the deterministic Kubernetes and metrics
// boundaries, so the UI, its screenshots, and its tests run without a
// cluster. Pretty logs, because a person is reading them.
import { NodeRuntime } from "@effect/platform-node";
import { KubernetesFake } from "@homelab/k8s/fake";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Layer } from "effect";

import { consoleServer } from "./server.ts";

NodeRuntime.runMain(
  Layer.launch(consoleServer(KubernetesFake, VictoriaMetricsFake))
);
