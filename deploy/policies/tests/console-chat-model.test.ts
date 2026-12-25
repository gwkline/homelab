// Offline contract: Ask's configured endpoint and model are the ones served.
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";
import { assert } from "vitest";
import YAML from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

interface Container {
  readonly args?: readonly string[];
  readonly env?: readonly { readonly name: string; readonly value?: string }[];
  readonly envFrom?: readonly {
    readonly configMapRef?: {
      readonly name: string;
      readonly optional?: boolean;
    };
  }[];
  readonly name: string;
  readonly ports?: readonly {
    readonly containerPort: number;
    readonly name?: string;
  }[];
}

interface K8sObject {
  readonly kind: string;
  readonly metadata: { readonly name: string };
  readonly spec: {
    readonly egress?: readonly unknown[];
    readonly ingress?: readonly unknown[];
    readonly podSelector?: unknown;
    readonly ports?: readonly unknown[];
    readonly selector?: unknown;
    readonly template?: {
      readonly metadata: { readonly labels: Record<string, string> };
      readonly spec: { readonly containers: readonly Container[] };
    };
  };
}

const render = Effect.fn("render")(function* render(dir: string) {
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
  return YAML.parseAllDocuments(result.stdout).map(
    (doc) => doc.toJS() as K8sObject
  );
});

const find = (docs: readonly K8sObject[], kind: string, name: string) => {
  const found = docs.find(
    (doc) => doc.kind === kind && doc.metadata.name === name
  );
  assert.isDefined(found, `${kind}/${name}`);
  return found as K8sObject;
};

const peer = (app: string) => [{ podSelector: { matchLabels: { app } } }];

it.live("Console Ask reaches the in-cluster chat model it names", () =>
  Effect.gen(function* verifyChatModelContract() {
    const home = yield* render("clusters/home");
    const model = yield* render("deploy/chat-model/base");
    const console = find(home, "Deployment", "console").spec.template?.spec
      .containers[0];
    const env = Object.fromEntries(
      console?.env?.map(({ name, value }) => [name, value]) ?? []
    );
    assert.deepInclude(console?.envFrom ?? [], {
      configMapRef: { name: "console-ask-mac", optional: true },
    });
    const url = new URL(env["CONSOLE_ASK_MODEL_URL"] ?? "");
    assert.strictEqual(url.hostname, "chat-model.agents.svc.cluster.local");
    assert.strictEqual(url.pathname, "/v1/chat/completions");

    const service = find(model, "Service", "chat-model");
    assert.deepEqual(service.spec.ports, [
      { name: "http", port: Number(url.port), targetPort: "http" },
    ]);
    assert.deepEqual(service.spec.selector, { app: "chat-model" });

    const pod = find(model, "Deployment", "chat-model").spec.template;
    assert.strictEqual(pod?.metadata.labels["app"], "chat-model");
    const server = pod?.spec.containers[0];
    assert.deepEqual(server?.ports, [
      { containerPort: Number(url.port), name: "http" },
    ]);
    const args = server?.args ?? [];
    assert.strictEqual(
      args[args.indexOf("--alias") + 1],
      env["CONSOLE_ASK_MODEL"]
    );

    const ports = [{ port: Number(url.port), protocol: "TCP" }];
    const ingress = find(model, "NetworkPolicy", "allow-console-to-chat-model");
    assert.deepEqual(ingress.spec.podSelector, {
      matchLabels: { app: "chat-model" },
    });
    assert.deepEqual(ingress.spec.ingress, [{ from: peer("console"), ports }]);
    const egress = find(home, "NetworkPolicy", "console-to-chat-model");
    assert.deepEqual(egress.spec.podSelector, {
      matchLabels: { app: "console" },
    });
    assert.deepEqual(egress.spec.egress, [{ to: peer("chat-model"), ports }]);
  }).pipe(Effect.provide(liveLayer))
);
