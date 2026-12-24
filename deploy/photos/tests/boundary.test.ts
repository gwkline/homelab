import path from "node:path";
import { execPath } from "node:process";

import { it } from "@effect/vitest";
import { Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { buildSync } from "esbuild";
import { assert, beforeAll } from "vitest";

import type { Resource } from "./fixtures.ts";
import {
  asRecord,
  dataOf,
  deployment,
  exactlyOne,
  fixtureLayer,
  readManifest,
  record,
  render,
} from "./fixtures.ts";

const ports: Readonly<Record<string, number>> = {
  "immich-server": 2283,
  "immich-db": 5432,
  "immich-cache": 6379,
};
const credentialKeys: Readonly<Record<string, readonly string[]>> = {
  "photos-db-bootstrap": ["password"],
  "photos-server": ["database-password", "cache-password"],
  "photos-cache": ["users.acl"],
};
const store = "onepassword-photos";
const byKind = (resources: readonly Resource[], kind: string) =>
  resources.filter((resource) => resource.kind === kind);
const selector = (app: string) => ({ matchLabels: { app } });
const normalize = (value: string) => value.trim().replaceAll(/\s+/gu, " ");
const settingsOf = (base: readonly Resource[]) =>
  exactlyOne(byKind(base, "ConfigMap"));
const fixture = Effect.all(
  {
    base: render("deploy/photos/base"),
    credentials: readManifest("deploy/photos/credentials.yaml"),
    home: render("clusters/home"),
  },
  { concurrency: "unbounded" }
).pipe(Effect.provide(fixtureLayer));
let input: Effect.Success<typeof fixture>;
beforeAll(async () => {
  input = await Effect.runPromise(fixture);
});

it("keeps the dedicated credential store and secrets out of base and home", () => {
  const { base, credentials, home } = input;
  const names = [store, ...Object.keys(credentialKeys)];
  for (const resource of [...base, ...home]) {
    assert.notInclude(names, resource.metadata.name);
    const ref = resource.spec?.secretStoreRef;
    if (ref !== undefined) {
      assert.notEqual(asRecord(ref).name, store);
    }
  }
  assert.sameMembers(
    credentials.map((resource) => resource.kind),
    ["ClusterSecretStore", "ExternalSecret", "ExternalSecret", "ExternalSecret"]
  );
  assert.sameMembers(
    credentials.map((resource) => resource.metadata.name),
    names
  );
  for (const resource of credentials) {
    assert.equal(resource.apiVersion, "external-secrets.io/v1");
    const { name, namespace } = resource.metadata;
    if (resource.kind === "ClusterSecretStore") {
      assert.equal(name, store);
      assert.notProperty(resource.metadata, "namespace");
      assert.deepEqual(resource.spec, {
        conditions: [{ namespaces: ["photos"] }],
        provider: {
          onepasswordSDK: {
            vault: "photos",
            auth: {
              serviceAccountSecretRef: {
                namespace: "external-secrets",
                name: "onepassword-photos-service-account",
                key: "token",
              },
            },
          },
        },
      });
    } else {
      const keys = credentialKeys[name];
      assert.isDefined(keys);
      assert.equal(namespace, "photos");
      assert.deepEqual(resource.spec, {
        refreshInterval: "1h",
        secretStoreRef: { kind: "ClusterSecretStore", name: store },
        target: { name, creationPolicy: "Owner" },
        data: keys.map((key) => ({
          secretKey: key,
          remoteRef: { key: `${name}/${key}` },
        })),
      });
    }
  }
});

it("limits workload credentials to the expected explicit references", () => {
  const expected = new Map<string, unknown>([
    [
      "immich-server",
      {
        DB_PASSWORD: { name: "photos-server", key: "database-password" },
        REDIS_PASSWORD: { name: "photos-server", key: "cache-password" },
      },
    ],
    [
      "immich-db",
      { POSTGRES_PASSWORD: { name: "photos-db-bootstrap", key: "password" } },
    ],
  ]);
  for (const resource of byKind(input.base, "Deployment")) {
    const pod = deployment(resource.spec).template.spec;
    assert.notProperty(pod, "imagePullSecrets");
    for (const container of [
      ...pod.containers,
      ...(pod.initContainers ?? []),
    ]) {
      assert.notProperty(container, "envFrom");
      const refs = Object.fromEntries(
        (container.env ?? []).flatMap(({ name, valueFrom }) =>
          valueFrom?.secretKeyRef === undefined
            ? []
            : [[name, valueFrom.secretKeyRef]]
        )
      );
      assert.deepEqual(refs, expected.get(container.name) ?? {});
    }
    for (const volume of pod.volumes) {
      assert.notProperty(volume, "projected");
    }
    assert.deepEqual(
      pod.volumes
        .filter((volume) => Object.hasOwn(volume, "secret"))
        .map((volume) => volume.secret),
      resource.metadata.name === "immich-cache"
        ? [{ secretName: "photos-cache", defaultMode: 288 }]
        : []
    );
  }
});

it("drops Photos logs before the home collector consumes the pod targets", () => {
  const configMap = exactlyOne(
    byKind(input.home, "ConfigMap").filter(
      (resource) => resource.metadata.name === "alloy-config"
    )
  );
  const config = dataOf(configMap.data)["config.alloy"];
  assert.isDefined(config);
  const rules = config
    .split('discovery.relabel "pods" {')[1]
    ?.split("loki.source.kubernetes")[0];
  const first = rules?.split("rule {")[1]?.split("}")[0];
  assert.isDefined(first);
  assert.equal(
    normalize(first),
    'source_labels = ["__meta_kubernetes_namespace"] regex = "^photos$" action = "drop"'
  );
  assert.lengthOf(config.split("loki.source.kubernetes"), 2);
  assert.include(
    normalize(config),
    'loki.source.kubernetes "pods" { targets = discovery.relabel.pods.output'
  );
});

const assertHomeInactive = (home: readonly Resource[]) => {
  for (const { kind, metadata } of home) {
    assert.notEqual(metadata.namespace, "photos", "Photos resource in home");
    if (kind === "Namespace") {
      assert.notEqual(metadata.name, "photos", "Photos namespace in home");
    }
  }
};

it("keeps Photos out of home and limits the base to dormant resource kinds", () => {
  assertHomeInactive(input.home);
  assert.sameMembers(
    input.base.map((resource) => resource.kind),
    [
      "Namespace",
      "ServiceAccount",
      "ConfigMap",
      "Deployment",
      "Deployment",
      "Deployment",
      "Service",
      "Service",
      "Service",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
    ]
  );
  for (const resource of input.base) {
    const { kind, metadata } = resource;
    if (kind === "Namespace") {
      assert.equal(metadata.name, "photos");
      assert.equal(
        metadata.labels?.["pod-security.kubernetes.io/enforce"],
        "restricted"
      );
      assert.equal(metadata.labels?.["policy.sigstore.dev/include"], "true");
    } else {
      assert.equal(metadata.namespace, "photos");
    }
    if (kind === "ServiceAccount") {
      assert.equal(metadata.name, "default");
      assert.isFalse(resource.automountServiceAccountToken);
    }
  }
});

const featureConfig = Schema.decodeUnknownSync(Schema.fromJsonString(record));

it("keeps workloads dormant, pinned, restricted and tied to their private storage", () => {
  const deployments = byKind(input.base, "Deployment");
  assert.sameMembers(
    deployments.map((resource) => resource.metadata.name),
    Object.keys(ports)
  );
  for (const resource of deployments) {
    const { name } = resource.metadata;
    const spec = deployment(resource.spec);
    assert.equal(spec.replicas, 0);
    assert.equal(asRecord(spec.strategy).type, "Recreate");
    assert.equal(spec.template.metadata.labels.app, name);
    const pod = spec.template.spec;
    assert.isFalse(pod.automountServiceAccountToken);
    const security = asRecord(pod.securityContext);
    assert.isTrue(security.runAsNonRoot);
    assert.equal(asRecord(security.seccompProfile).type, "RuntimeDefault");
    if (name !== "immich-server") {
      assert.notProperty(pod, "initContainers");
    }
    const container = exactlyOne(pod.containers);
    assert.match(container.image, /@sha256:[0-9a-f]{64}$/u);
    const containerSecurity = asRecord(container.securityContext);
    assert.isFalse(containerSecurity.allowPrivilegeEscalation);
    assert.deepEqual(asRecord(containerSecurity.capabilities).drop, ["ALL"]);
    assert.isDefined(container.ports);
    assert.equal(container.ports[0].containerPort, ports[name]);
    assert.sameMembers(
      Object.keys(asRecord(asRecord(container.resources).limits)),
      ["cpu", "memory", "ephemeral-storage"]
    );
    for (const volume of pod.volumes) {
      assert.notProperty(volume, "hostPath");
    }
    const mounts = container.volumeMounts ?? [];
    const mounted = (mountPath: string) => {
      const mount = exactlyOne(
        mounts.filter((entry) => entry.mountPath === mountPath)
      );
      return exactlyOne(
        pod.volumes.filter((volume) => volume.name === mount.name)
      );
    };
    const claim = (mountPath: string) =>
      asRecord(mounted(mountPath).persistentVolumeClaim).claimName;
    const env = new Map(
      (container.env ?? []).map((entry) => [entry.name, entry])
    );
    if (name === "immich-db") {
      assert.equal(claim("/var/lib/postgresql"), "photos-db");
      assert.equal(env.get("PGDATA")?.value, "/var/lib/postgresql/19/docker");
      assert.equal(
        env.get("POSTGRES_PASSWORD")?.valueFrom?.secretKeyRef?.name,
        "photos-db-bootstrap"
      );
    } else if (name === "immich-server") {
      assert.notProperty(security, "fsGroup");
      const guard = exactlyOne(pod.initContainers ?? []);
      assert.equal(guard.image, container.image);
      assert.deepEqual(guard.command, [
        "node",
        "/etc/immich/check-media.mjs",
        "/volume",
      ]);
      assert.deepEqual(guard.env, [
        {
          name: "PHOTOS_VOLUME_ID",
          valueFrom: { configMapKeyRef: { name: "photos-volume", key: "id" } },
        },
      ]);
      assert.deepEqual(guard.securityContext, {
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ["ALL"] },
      });
      assert.sameDeepMembers(
        [...(guard.volumeMounts ?? [])],
        [
          { name: "media", mountPath: "/volume", readOnly: true },
          { name: "settings", mountPath: "/etc/immich", readOnly: true },
        ]
      );
      assert.deepEqual(
        mounts.filter((mount) => mount.name === "media"),
        [{ name: "media", mountPath: "/data", subPath: "library" }]
      );
      assert.equal(claim("/data"), "photos-media");
      assert.property(asRecord(mounted("/cache").emptyDir), "sizeLimit");
      assert.equal(env.get("DB_USERNAME")?.value, "immich_app");
      for (const password of ["DB_PASSWORD", "REDIS_PASSWORD"]) {
        assert.equal(
          env.get(password)?.valueFrom?.secretKeyRef?.name,
          "photos-server"
        );
      }
      const settings = settingsOf(input.base);
      assert.equal(
        asRecord(mounted("/etc/immich").configMap).name,
        settings.metadata.name
      );
      const config = featureConfig(dataOf(settings.data)["config.json"]);
      for (const feature of [
        "machineLearning",
        "map",
        "reverseGeocoding",
        "newVersionCheck",
      ]) {
        assert.isFalse(asRecord(config[feature]).enabled);
      }
    } else {
      assert.equal(claim("/data"), "photos-queue");
      assert.equal(
        asRecord(mounted("/etc/valkey").secret).secretName,
        "photos-cache"
      );
      assert.isArray(container.args);
      assert.include(container.args, "--aclfile");
    }
  }
});

it("exposes only the expected ClusterIP services", () => {
  const services = byKind(input.base, "Service");
  assert.sameMembers(
    services.map((resource) => resource.metadata.name),
    Object.keys(ports)
  );
  for (const [name, port] of Object.entries(ports)) {
    const service = exactlyOne(
      services.filter((resource) => resource.metadata.name === name)
    );
    assert.deepEqual(service.metadata.annotations ?? {}, {});
    assert.deepEqual(service.spec, {
      type: "ClusterIP",
      selector: { app: name },
      ports: [
        {
          name: name.replace(/^immich-/u, ""),
          protocol: "TCP",
          port,
          targetPort: port,
        },
      ],
    });
  }
});

// NetworkPolicies are additive, so compare the full multiset of grants.
const assertOnlyDependencyGrants = (base: readonly Resource[]) => {
  const server = selector("immich-server");
  const dependencies = ["immich-db", "immich-cache"] as const;
  const tcp = (app: (typeof dependencies)[number]) => [
    { protocol: "TCP", port: ports[app] },
  ];
  const dns = {
    namespaceSelector: {
      matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
    },
    podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
  };
  assert.sameDeepMembers(
    byKind(base, "NetworkPolicy").map((resource) => resource.spec),
    [
      { podSelector: {}, policyTypes: ["Ingress", "Egress"] },
      ...dependencies.map((app) => ({
        podSelector: selector(app),
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: server }], ports: tcp(app) }],
      })),
      {
        podSelector: server,
        policyTypes: ["Egress"],
        egress: [
          ...dependencies.map((app) => ({
            to: [{ podSelector: selector(app) }],
            ports: tcp(app),
          })),
          {
            to: [dns],
            ports: ["UDP", "TCP"].map((protocol) => ({ protocol, port: 53 })),
          },
        ],
      },
    ],
    "unexpected Photos network grants"
  );
};

it("only lets the server reach dependencies and CoreDNS", () => {
  assertOnlyDependencyGrants(input.base);
});

it("rejects a Photos namespace in home and an extra base network grant", () => {
  const namespace = exactlyOne(byKind(input.base, "Namespace"));
  assert.throws(
    () => assertHomeInactive([...input.home, namespace]),
    "Photos namespace in home"
  );
  const extra = {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { name: "unexpected-ingress", namespace: "photos" },
    spec: { podSelector: {}, policyTypes: ["Ingress"], ingress: [{}] },
  };
  assert.throws(
    () => assertOnlyDependencyGrants([...input.base, extra]),
    "unexpected Photos network grants"
  );
});

it("commits the mount guard bundled from its current source", () => {
  const root = new URL("../../../", import.meta.url);
  const { outputFiles } = buildSync({
    absWorkingDir: new URL("apps/photos/", root).pathname,
    bundle: true,
    entryPoints: ["../../deploy/photos/check-media.ts"],
    format: "esm",
    minify: true,
    outfile: "../../deploy/photos/base/check-media.mjs",
    platform: "node",
    target: "node24",
    write: false,
  });
  assert.strictEqual(
    dataOf(settingsOf(input.base).data)["check-media.mjs"],
    outputFiles[0]?.text,
    "check-media bundle is stale; run npm run build:check-media -w apps/photos"
  );
  // Client-side `kubectl apply` copies the ConfigMap into an annotation,
  // which the API caps at 256 KiB.
  assert.isBelow(
    Buffer.byteLength(JSON.stringify(settingsOf(input.base))),
    256 * 1024
  );
});

it.live(
  "the rendered mount guard refuses missing, wrong and linked media",
  () =>
    Effect.gen(function* runMountGuard() {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const tmp = yield* fs.makeTempDirectoryScoped({
        prefix: "photos-boundary-",
      });
      const script = path.join(tmp, "check-media.mjs");
      const source = dataOf(settingsOf(input.base).data)["check-media.mjs"];
      assert.isDefined(source);
      yield* fs.writeFileString(script, source);
      const volume = path.join(tmp, "private-volume");
      const library = path.join(volume, "library");
      const marker = path.join(volume, ".photos-volume");
      const other = path.join(tmp, "other");
      const elsewhere = path.join(tmp, "elsewhere");
      const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      const check = Effect.fnUntraced(function* check(
        expected: string,
        code: number
      ) {
        const child = yield* spawner.spawn(
          ChildProcess.make(execPath, [script, volume], {
            env: { PHOTOS_VOLUME_ID: expected },
            stdin: "ignore",
          })
        );
        const [output, exitCode] = yield* Effect.all(
          [child.all.pipe(Stream.decodeText, Stream.mkString), child.exitCode],
          { concurrency: "unbounded" }
        );
        assert.equal(Number(exitCode), code);
        assert.equal(
          output.trimEnd(),
          code === 0
            ? ""
            : "Photos media verification failed. Check the storage mount."
        );
      }, Effect.scoped);
      yield* fs.makeDirectory(volume);
      yield* check(id, 1);
      assert.deepEqual(yield* fs.readDirectory(volume), []);
      yield* fs.makeDirectory(library);
      yield* check(id, 1);
      yield* fs.writeFileString(marker, `${id}\n`);
      yield* check(id, 0);
      yield* check("", 1);
      yield* check("bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee", 1);
      yield* fs.rename(library, elsewhere);
      yield* check(id, 1);
      yield* fs.symlink(elsewhere, library);
      yield* check(id, 1);
      yield* fs.remove(library);
      yield* fs.rename(elsewhere, library);
      yield* fs.rename(marker, other);
      yield* fs.symlink(other, marker);
      yield* check(id, 1);
      yield* fs.remove(marker);
      yield* fs.link(other, marker);
      yield* check(id, 1);
    }).pipe(Effect.provide(fixtureLayer))
);
