import path from "node:path";
import { execPath } from "node:process";

import { it } from "@effect/vitest";
import { Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { buildSync } from "esbuild";
import { assert, beforeAll } from "vitest";

import { RESTIC_IMAGE } from "../../nas-backup/manifests.ts";
import { immichPostgresImage } from "../manifests.ts";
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
  "immich-machine-learning": 3003,
};
const credentialKeys: Readonly<Record<string, readonly string[]>> = {
  "photos-db-bootstrap": ["password"],
  "photos-server": ["database-password", "cache-password"],
  "photos-cache": ["users.acl"],
  "photos-backup-b2": ["keyID", "appKey", "repository"],
  "photos-backup-restic": ["password"],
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
    [
      "ClusterSecretStore",
      ...Object.keys(credentialKeys).map(() => "ExternalSecret"),
    ]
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
      "Deployment",
      "Service",
      "Service",
      "Service",
      "Service",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "NetworkPolicy",
      "CronJob",
      "CronJob",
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
const assertFeatures = (json: string | undefined) => {
  const config = featureConfig(json);
  for (const [feature, enabled] of Object.entries({
    machineLearning: true,
    map: true,
    newVersionCheck: false,
    reverseGeocoding: true,
  })) {
    assert.equal(asRecord(config[feature]).enabled, enabled, feature);
  }
};

it("keeps backup suspended until activation and restores only from offsite scratch data", () => {
  const jobs = byKind(input.base, "CronJob");
  for (const [name, schedule] of [
    ["photos-backup", "15 2 * * *"],
    ["photos-restore-drill", "30 4 * * 0"],
  ]) {
    const job = exactlyOne(
      jobs.filter((resource) => resource.metadata.name === name)
    );
    const spec = asRecord(job.spec);
    assert.include(spec, {
      concurrencyPolicy: "Forbid",
      schedule,
      startingDeadlineSeconds: 21_600,
      suspend: true,
    });
    const template = asRecord(
      asRecord(asRecord(spec.jobTemplate).spec).template
    );
    assert.deepEqual(asRecord(template.metadata).labels, {
      "app.kubernetes.io/name": name,
    });
    const pod = asRecord(template.spec);
    assert.isFalse(pod.automountServiceAccountToken);
    assert.isTrue(asRecord(pod.securityContext).runAsNonRoot);
    assert.notProperty(pod, "nodeSelector");
    assert.isArray(pod.initContainers);
    assert.isArray(pod.containers);
    assert.isArray(pod.volumes);
    const backup = name === "photos-backup";
    const init = asRecord(
      exactlyOne(
        pod.initContainers.filter(
          (container) => asRecord(container).name !== "check-media"
        )
      )
    );
    const main = asRecord(exactlyOne(pod.containers));
    const restic = backup ? main : init;
    const postgres = backup ? init : main;
    assert.include(restic, {
      name: backup ? "restic" : "fetch-backup",
      image: RESTIC_IMAGE,
    });
    assert.include(postgres, {
      name: backup ? "dump-db" : "verify-db",
      image: immichPostgresImage,
    });
    assert.isArray(restic.env);
    assert.deepInclude(restic.env, {
      name: "RESTIC_REPOSITORY",
      valueFrom: {
        secretKeyRef: { key: "repository", name: "photos-backup-b2" },
      },
    });
    assert.deepInclude(pod.volumes, {
      name: "restic-password",
      secret: { secretName: "photos-backup-restic" },
    });
    const claims = pod.volumes
      .map(asRecord)
      .flatMap((volume) => volume.persistentVolumeClaim ?? []);
    assert.deepEqual(
      claims,
      backup ? [{ claimName: "photos-media", readOnly: true }] : []
    );
    const resticScript = String(restic.args);
    const pgScript = String(postgres.args);
    assert.include(resticScript, "--host photos");
    if (backup) {
      assert.isArray(restic.volumeMounts);
      assert.deepInclude(restic.volumeMounts, {
        mountPath: "/media",
        name: "media",
        readOnly: true,
        subPath: "library",
      });
      assert.include(resticScript, "--keep-daily 14 --keep-weekly 8 --prune");
      assert.include(resticScript, "/tmp/backup.json || exit $?");
      assert.include(resticScript, 'tag --add complete "$snapshot"');
      assert.include(
        resticScript,
        "forget --host photos --group-by host,paths,tags --keep-daily"
      );
      assert.include(
        pgScript,
        "pg_dump --format=custom --no-owner --no-privileges"
      );
      assert.include(pgScript, "[ -s /staging/immich.dump ]");
    } else {
      assert.notProperty(postgres, "env");
      assert.notInclude(JSON.stringify(pod), "photos-server");
      assert.notInclude(JSON.stringify(pod), "photos-db-bootstrap");
      assert.include(resticScript, String.raw`path !~ /\/\./`);
      assert.include(
        resticScript,
        "snapshots --json --host photos --tag complete"
      );
      assert.include(resticScript, "$4 <= 8388608");
      assert.include(resticScript, "no eligible Photos sample file");
      assert.include(resticScript, "--verify --target /verify/db");
      assert.include(resticScript, "--verify --target /verify/media");
      assert.include(resticScript, "Photos sample was not restored");
      assert.include(pgScript, "pg_restore --exit-on-error");
      assert.include(pgScript, "Restored Photos database has no public tables");
    }
  }
});

it("requires the same media identity guard before Photos backup and startup", () => {
  const server = exactlyOne(
    byKind(input.base, "Deployment").filter(
      (resource) => resource.metadata.name === "immich-server"
    )
  );
  const backup = exactlyOne(
    byKind(input.base, "CronJob").filter(
      (resource) => resource.metadata.name === "photos-backup"
    )
  );
  const job = asRecord(asRecord(asRecord(backup.spec).jobTemplate).spec);
  const pod = asRecord(asRecord(job.template).spec);
  const serverPod = asRecord(asRecord(asRecord(server.spec).template).spec);
  assert.isArray(serverPod.initContainers);
  assert.isArray(pod.initContainers);
  assert.deepEqual(pod.initContainers[0], exactlyOne(serverPod.initContainers));
  assert.include(asRecord(pod.initContainers[1]), { name: "dump-db" });
  assert.isArray(pod.volumes);
  assert.deepInclude(pod.volumes, {
    configMap: { name: settingsOf(input.base).metadata.name },
    name: "settings",
  });
});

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
      assertFeatures(dataOf(settings.data)["config.json"]);
    } else if (name === "immich-machine-learning") {
      assert.property(asRecord(mounted("/cache").emptyDir), "sizeLimit");
      assert.lengthOf(pod.volumes, 1);
      assert.notProperty(container, "env");
      assert.include(asRecord(pod), { runtimeClassName: "nvidia" });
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
  const backup = { matchLabels: { "app.kubernetes.io/name": "photos-backup" } };
  const drill = {
    matchLabels: { "app.kubernetes.io/name": "photos-restore-drill" },
  };
  const dependencies = [
    "immich-db",
    "immich-machine-learning",
    "immich-cache",
  ] as const;
  const tcp = (app: (typeof dependencies)[number]) => [
    { protocol: "TCP", port: ports[app] },
  ];
  const dns = {
    namespaceSelector: {
      matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
    },
    podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
  };
  const dnsRule = {
    to: [dns],
    ports: ["UDP", "TCP"].map((protocol) => ({ protocol, port: 53 })),
  };
  const publicHttps = {
    to: [
      {
        ipBlock: {
          cidr: "0.0.0.0/0",
          except: [
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "169.254.0.0/16",
            "100.64.0.0/10",
          ],
        },
      },
    ],
    ports: [{ protocol: "TCP", port: 443 }],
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
        podSelector: selector("immich-db"),
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: backup }], ports: tcp("immich-db") }],
      },
      {
        podSelector: backup,
        policyTypes: ["Egress"],
        egress: [
          {
            to: [{ podSelector: selector("immich-db") }],
            ports: tcp("immich-db"),
          },
          dnsRule,
          publicHttps,
        ],
      },
      {
        podSelector: drill,
        policyTypes: ["Egress"],
        egress: [dnsRule, publicHttps],
      },
      {
        podSelector: selector("immich-machine-learning"),
        policyTypes: ["Egress"],
        egress: [dnsRule, publicHttps],
      },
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

it("allows only workload dependencies and the narrow backup egress grants", () => {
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
