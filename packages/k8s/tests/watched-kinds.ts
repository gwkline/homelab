// Each of the non-polled watches, with the least object its decoder reads.
import { cronJobSpec } from "../src/kinds/cronjob.ts";
import { deploymentSpec } from "../src/kinds/deployment.ts";
import { eventSpec } from "../src/kinds/event.ts";
import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { ingressSpec } from "../src/kinds/ingress.ts";
import { jobSpec } from "../src/kinds/job.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import { replicaSetSpec } from "../src/kinds/replicaset.ts";
import { serviceSpec } from "../src/kinds/service.ts";
import { statefulSetSpec } from "../src/kinds/statefulset.ts";
import type { KindSpec } from "../src/registry.ts";
import type { Watched } from "./held-watch.ts";

const containers = [{ image: "fixture:1", name: "app" }];
const template = { spec: { containers } };
const selector = { matchLabels: {} };

const kind =
  <A>(spec: KindSpec<A>): Watched =>
  (kubernetes, hooks) =>
    kubernetes.watchKind(spec, hooks);

export const KINDS: readonly [string, Watched, object][] = [
  ["namespaces", kind(namespaceSpec), { status: { phase: "Active" } }],
  [
    "events",
    kind(eventSpec),
    {
      involvedObject: { kind: "Pod", name: "p" },
      message: "m",
      reason: "r",
      type: "Normal",
    },
  ],
  ["services", kind(serviceSpec), { spec: {} }],
  ["ingresses", kind(ingressSpec), { spec: { ingressClassName: "tailscale" } }],
  [
    "pods",
    (kubernetes, hooks) => kubernetes.watchPods(hooks),
    { spec: { containers }, status: {} },
  ],
  ["jobs", kind(jobSpec), { spec: { template } }],
  [
    "cronJobs",
    kind(cronJobSpec),
    {
      spec: {
        jobTemplate: {
          spec: { template: { spec: { containers, restartPolicy: "Never" } } },
        },
        schedule: "0 0 * * *",
      },
    },
  ],
  ["deployments", kind(deploymentSpec), { spec: { template } }],
  ["replicaSets", kind(replicaSetSpec), { spec: { selector, template } }],
  [
    "statefulSets",
    kind(statefulSetSpec),
    { spec: { serviceName: "s", template } },
  ],
  [
    "nodes",
    (kubernetes, hooks) => kubernetes.watchNodes(hooks),
    { spec: {}, status: {} },
  ],
  ["externalSecrets", kind(externalSecretSpec), {}],
];
