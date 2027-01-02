// Offline contract: Console may reach only the fixed Knowledge corpus.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Predicate } from "effect";
import { assert } from "vitest";
import YAML from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

interface K8sObject {
  readonly kind?: string;
  readonly metadata?: {
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly roleRef?: {
    readonly kind?: string;
    readonly name?: string;
  };
  readonly rules?: readonly unknown[];
  readonly spec?: Record<string, unknown>;
  readonly subjects?: readonly unknown[];
}

const isK8sObject = (value: unknown): value is K8sObject =>
  Predicate.isObject(value);

const asArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const asObject = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : {};

const renderKustomize = Effect.fn("renderKustomize")(function* renderKustomize(
  dir: string
) {
  const proc = yield* Process;
  const result = yield* proc
    .run({
      args: ["kustomize", dir],
      command: "kubectl",
      cwd: REPO_ROOT,
      env: { KUBECONFIG: "/dev/null" },
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.flatMap(expectSuccess));
  const docs: readonly K8sObject[] = YAML.parseAllDocuments(result.stdout)
    .map((doc) => doc.toJS() as unknown)
    .filter(isK8sObject);
  return docs;
});

const renderHome = Effect.runSync(
  Effect.cached(renderKustomize("clusters/home"))
);
const renderKnowledge = Effect.runSync(
  Effect.cached(renderKustomize("deploy/knowledge/base"))
);

it.live(
  "reconcile runs every thirty minutes and can reach only DNS and ingest",
  () =>
    Effect.gen(function* verifyKnowledgeReconcile() {
      const docs = yield* renderKnowledge;
      const find = (kind: string, name: string) =>
        docs.find(
          (doc) =>
            doc.kind === kind &&
            doc.metadata?.name === name &&
            doc.metadata.namespace === "agents"
        );
      const cron = find("CronJob", "knowledge-reconcile");
      assert.exists(cron);
      const spec = asObject(cron?.spec);
      assert.equal(spec.schedule, "*/30 * * * *");
      assert.equal(spec.concurrencyPolicy, "Forbid");
      assert.equal(spec.startingDeadlineSeconds, 300);
      const job = asObject(asObject(spec.jobTemplate).spec);
      assert.equal(job.activeDeadlineSeconds, 600);
      assert.equal(job.backoffLimit, 1);
      const pod = asObject(job.template);
      const podSpec = asObject(pod.spec);
      assert.include(asObject(asObject(pod.metadata).labels), {
        app: "knowledge-reconcile",
      });
      assert.isFalse(podSpec.automountServiceAccountToken);
      assert.include(asObject(podSpec.securityContext), {
        runAsNonRoot: true,
        runAsUser: 1000,
      });
      assert.deepEqual(podSpec.volumes, [
        {
          name: "knowledge-token",
          secret: { secretName: "knowledge-api-token" },
        },
      ]);
      const [container, ...others] = asArray(podSpec.containers);
      assert.deepEqual(others, []);
      const reconciler = asObject(container);
      assert.deepEqual(reconciler.command, [
        "/usr/local/bin/knowledge",
        "reconcile",
      ]);
      assert.isTrue(
        asObject(reconciler.securityContext).readOnlyRootFilesystem
      );
      assert.deepEqual(reconciler.volumeMounts, [
        { mountPath: "/secrets", name: "knowledge-token", readOnly: true },
      ]);
      const peer = (app: string) => ({ podSelector: { matchLabels: { app } } });
      const ingestPort = { port: 3100, protocol: "TCP" };
      assert.deepEqual(
        find("NetworkPolicy", "knowledge-reconcile-egress")?.spec,
        {
          egress: [
            {
              ports: [
                { port: 53, protocol: "UDP" },
                { port: 53, protocol: "TCP" },
              ],
              to: [
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "kube-system",
                    },
                  },
                  podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
                },
              ],
            },
            { ports: [ingestPort], to: [peer("knowledge-ingest")] },
          ],
          ...peer("knowledge-reconcile"),
          policyTypes: ["Egress"],
        }
      );
      const ingest = find("NetworkPolicy", "allow-to-knowledge-ingest")?.spec;
      assert.deepEqual(
        ingest?.podSelector,
        peer("knowledge-ingest").podSelector
      );
      assert.deepEqual(ingest?.ingress, [
        {
          from: [
            peer("knowledge-retrieval"),
            peer("knowledge-reconcile"),
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "backup",
                },
              },
              podSelector: {
                matchLabels: { app: "knowledge-personal-publish" },
              },
            },
            peer("victoriametrics"),
          ],
          ports: [ingestPort],
        },
      ]);
    }).pipe(Effect.provide(liveLayer))
);

const hasEnv = (
  envList: readonly unknown[],
  predicate: (entry: Record<string, unknown>) => boolean
): boolean => envList.some((entry) => predicate(asObject(entry)));

const checkConsoleDeployment = (docs: readonly K8sObject[]): boolean =>
  docs.some((doc) => {
    if (
      doc.kind !== "Deployment" ||
      doc.metadata?.namespace !== "agents" ||
      doc.metadata?.name !== "console"
    ) {
      return false;
    }
    const containers = asArray(
      asObject(asObject(asObject(doc.spec).template).spec).containers
    );
    return containers.some((container) => {
      const c = asObject(container);
      if (c.name !== "console") {
        return false;
      }
      const env = asArray(c.env);
      return (
        hasEnv(
          env,
          (e) =>
            e.name === "CONSOLE_KNOWLEDGE_API_BASE" &&
            e.value ===
              "http://knowledge-retrieval-http.agents.svc.cluster.local:3000"
        ) &&
        hasEnv(
          env,
          (e) =>
            e.name === "CONSOLE_KNOWLEDGE_NAMESPACE" && e.value === "personal"
        ) &&
        hasEnv(
          env,
          (e) =>
            e.name === "CONSOLE_ACTION_ACTORS" &&
            asObject(asObject(e.valueFrom).configMapKeyRef).name ===
              "console-action-actors"
        ) &&
        hasEnv(
          env,
          (e) =>
            e.name === "CONSOLE_KNOWLEDGE_API_TOKEN" &&
            asObject(asObject(e.valueFrom).secretKeyRef).name ===
              "knowledge-search-token" &&
            asObject(asObject(e.valueFrom).secretKeyRef).key === "token"
        )
      );
    });
  });

const checkKnowledgeRetrievalDeployment = (
  docs: readonly K8sObject[]
): boolean =>
  docs.some((doc) => {
    if (
      doc.kind !== "Deployment" ||
      doc.metadata?.namespace !== "agents" ||
      doc.metadata?.name !== "knowledge-retrieval"
    ) {
      return false;
    }
    const containers = asArray(
      asObject(asObject(asObject(doc.spec).template).spec).containers
    );
    return containers.some((container) => {
      const c = asObject(container);
      if (c.name !== "knowledge-retrieval") {
        return false;
      }
      const env = asArray(c.env);
      return (
        hasEnv(
          env,
          (e) =>
            e.name === "KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE" &&
            e.value === "personal"
        ) &&
        hasEnv(
          env,
          (e) =>
            e.name === "KNOWLEDGE_RETRIEVAL_SEARCH_TOKEN_FILE" &&
            e.value === "/secrets-search/token"
        )
      );
    });
  });

const hasTcpPort3000 = (ports: readonly unknown[]): boolean =>
  ports.some((port) => {
    const p = asObject(port);
    return p.protocol === "TCP" && p.port === 3000;
  });

const hasPodAppLabel = (peers: readonly unknown[], app: string): boolean =>
  peers.some(
    (peer) =>
      asObject(asObject(asObject(peer).podSelector).matchLabels).app === app
  );

const checkConsoleToKnowledgePolicy = (docs: readonly K8sObject[]): boolean =>
  docs.some((doc) => {
    if (
      doc.kind !== "NetworkPolicy" ||
      doc.metadata?.name !== "console-to-knowledge" ||
      doc.metadata?.namespace !== "agents"
    ) {
      return false;
    }
    const spec = asObject(doc.spec);
    if (asObject(asObject(spec.podSelector).matchLabels).app !== "console") {
      return false;
    }
    return asArray(spec.egress).some((rule) => {
      const r = asObject(rule);
      return (
        hasPodAppLabel(asArray(r.to), "knowledge-retrieval") &&
        hasTcpPort3000(asArray(r.ports))
      );
    });
  });

const checkAllowToKnowledgeRetrievalPolicy = (
  docs: readonly K8sObject[]
): boolean =>
  docs.some((doc) => {
    if (
      doc.kind !== "NetworkPolicy" ||
      doc.metadata?.name !== "allow-to-knowledge-retrieval" ||
      doc.metadata?.namespace !== "agents"
    ) {
      return false;
    }
    const spec = asObject(doc.spec);
    if (
      asObject(asObject(spec.podSelector).matchLabels).app !==
      "knowledge-retrieval"
    ) {
      return false;
    }
    return asArray(spec.ingress).some((rule) => {
      const r = asObject(rule);
      return (
        hasPodAppLabel(asArray(r.from), "console") &&
        hasTcpPort3000(asArray(r.ports))
      );
    });
  });

const checkAuditRole = (docs: readonly K8sObject[]): boolean =>
  docs.some(
    (doc) =>
      doc.kind === "Role" &&
      doc.metadata?.namespace === "console-audit" &&
      doc.metadata?.name === "console-knowledge-audit" &&
      isDeepStrictEqual(doc.rules, [
        { apiGroups: [""], resources: ["configmaps"], verbs: ["create"] },
      ])
  );

const checkAuditRoleBinding = (docs: readonly K8sObject[]): boolean =>
  docs.some(
    (doc) =>
      doc.kind === "RoleBinding" &&
      doc.metadata?.namespace === "console-audit" &&
      doc.metadata?.name === "console-knowledge-audit" &&
      doc.roleRef?.name === "console-knowledge-audit" &&
      isDeepStrictEqual(doc.subjects, [
        { kind: "ServiceAccount", name: "console", namespace: "agents" },
      ])
  );

const checkKnowledgeSearchToken = (docs: readonly K8sObject[]): boolean =>
  docs.some((doc) => {
    if (
      doc.kind !== "ExternalSecret" ||
      doc.metadata?.namespace !== "agents" ||
      doc.metadata?.name !== "knowledge-search-token"
    ) {
      return false;
    }
    const spec = asObject(doc.spec);
    if (asObject(spec.target).name !== "knowledge-search-token") {
      return false;
    }
    return asArray(spec.data).some((entry) => {
      const d = asObject(entry);
      return (
        d.secretKey === "token" &&
        asObject(d.remoteRef).key === "knowledge-search-token/token"
      );
    });
  });

const consoleKnowledgeViolations = (
  docs: readonly K8sObject[]
): readonly string[] => {
  const violations: string[] = [];
  if (!checkConsoleDeployment(docs)) {
    violations.push("missing or invalid agents/console Knowledge env contract");
  }
  if (!checkKnowledgeRetrievalDeployment(docs)) {
    violations.push(
      "missing or invalid agents/knowledge-retrieval search contract"
    );
  }
  if (!checkConsoleToKnowledgePolicy(docs)) {
    violations.push("missing or invalid console-to-knowledge NetworkPolicy");
  }
  if (!checkAllowToKnowledgeRetrievalPolicy(docs)) {
    violations.push(
      "missing or invalid allow-to-knowledge-retrieval NetworkPolicy"
    );
  }
  if (!checkAuditRole(docs)) {
    violations.push("missing or invalid console-knowledge-audit Role");
  }
  if (!checkAuditRoleBinding(docs)) {
    violations.push("missing or invalid console-knowledge-audit RoleBinding");
  }
  if (!checkKnowledgeSearchToken(docs)) {
    violations.push("missing or invalid knowledge-search-token ExternalSecret");
  }
  return violations;
};

it.live(
  "rendered home and Knowledge manifests satisfy the Console Knowledge access contract",
  () =>
    Effect.gen(function* verifyConsoleKnowledgeContract() {
      const home = yield* renderHome;
      const knowledge = yield* renderKnowledge;
      const docs = [...home, ...knowledge];
      assert.deepEqual(consoleKnowledgeViolations(docs), []);
    }).pipe(Effect.provide(liveLayer))
);

it.live(
  "rejects missing or altered podSelector labels and widened audit verbs",
  () =>
    Effect.gen(function* verifyConsoleKnowledgeRejections() {
      const home = yield* renderHome;
      const knowledge = yield* renderKnowledge;
      const baseline = [...home, ...knowledge];

      const brokenPolicy = structuredClone(baseline).map((doc) => {
        if (
          doc.kind === "NetworkPolicy" &&
          doc.metadata?.name === "console-to-knowledge"
        ) {
          return {
            ...doc,
            spec: {
              ...asObject(doc.spec),
              podSelector: { matchLabels: { app: "other" } },
            },
          };
        }
        return doc;
      });
      assert.include(
        consoleKnowledgeViolations(brokenPolicy),
        "missing or invalid console-to-knowledge NetworkPolicy"
      );

      const widenedAudit = structuredClone(baseline).map((doc) => {
        if (
          doc.kind === "Role" &&
          doc.metadata?.name === "console-knowledge-audit"
        ) {
          return {
            ...doc,
            rules: [
              {
                apiGroups: [""],
                resources: ["configmaps"],
                verbs: ["create", "delete"],
              },
            ],
          };
        }
        return doc;
      });
      assert.include(
        consoleKnowledgeViolations(widenedAudit),
        "missing or invalid console-knowledge-audit Role"
      );
    }).pipe(Effect.provide(liveLayer))
);
