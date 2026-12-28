import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, test } from "vitest";
import { parseAllDocuments } from "yaml";

import type { CronJobManifest } from "./manifest-schema.ts";

const root = path.join(import.meta.dirname, "../..");

interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec: Record<string, unknown>;
}

const render = (base: string) =>
  parseAllDocuments(
    execFileSync("kubectl", ["kustomize", `deploy/${base}/base`], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
    })
  ).map((doc) => doc.toJS() as Resource);

const get = (docs: readonly Resource[], kind: string, name: string) => {
  const resource = docs.find(
    (doc) => doc.kind === kind && doc.metadata.name === name
  );
  if (!resource || resource.metadata.namespace !== "agents") {
    throw new Error(`Missing agents/${name} (${kind})`);
  }
  return resource;
};

const tolerations = ["not-ready", "unreachable"].map((taint) => ({
  effect: "NoExecute",
  key: `node.kubernetes.io/${taint}`,
  operator: "Exists",
  tolerationSeconds: 30,
}));

const resticFixture = `#!/bin/sh
set -eu
action="$1"
shift
printf '%s\\n' "$action" >> "$TRACE"
case "$action" in
  init) ;;
  backup)
    while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
    shift
    "$@" > "$REPOSITORY/pending.tar"
    mv "$REPOSITORY/pending.tar" "$REPOSITORY/data.tar"
    ;;
  forget) ;;
  dump)
    [ "$#" = 2 ] && [ "$1" = fixture-id ] && [ "$2" = /data.tar ]
    cat "$REPOSITORY/data.tar"
    ;;
  *) exit 2 ;;
esac
`;

const wgetFixture = `#!/bin/sh
set -eu
for arg do url="$arg"; done
case "$url" in
  http://victoriametrics.agents.svc:8428/snapshot/create)
    echo create >> "$TRACE"
    if [ -n "$VM_RESPONSE" ]; then
      printf '%s\\n' "$VM_RESPONSE"
    else
      printf '%s\\n' '{"status":"ok","snapshot":"fixture"}'
    fi
    ;;
  'http://victoriametrics.agents.svc:8428/snapshot/delete?snapshot=fixture')
    echo delete >> "$TRACE"
    rm -rf "$SOURCE/snapshots/fixture"
    printf '%s\\n' '{"status":"ok"}'
    ;;
  *) exit 2 ;;
esac
`;

const withFixture = (
  run: (fixture: {
    source: string;
    destination: string;
    env: NodeJS.ProcessEnv;
  }) => void
) => {
  const home = mkdtempSync(path.join(tmpdir(), "observability-durability-"));
  try {
    const source = path.join(home, "source");
    const destination = path.join(home, "destination");
    const repo = path.join(home, "repository");
    for (const dir of [source, destination, repo]) {
      mkdirSync(dir);
    }
    for (const [name, script] of [
      ["restic", resticFixture],
      ["wget", wgetFixture],
    ] as const) {
      writeFileSync(path.join(home, name), script, { mode: 0o700 });
    }
    run({
      destination,
      env: {
        ...process.env,
        PATH: `${home}:${process.env.PATH ?? ""}`,
        REPOSITORY: repo,
        SNAPSHOT_ID: "fixture-id",
        SOURCE: source,
        TRACE: path.join(home, "trace"),
        VM_RESPONSE: "",
      },
      source,
    });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

const runScript = (script: string, data: string, env: NodeJS.ProcessEnv) =>
  spawnSync(
    "bash",
    ["-c", script.replaceAll(/\/data(?=["/])/gu, `\${FIXTURE_DATA}`)],
    {
      encoding: "utf-8",
      env: { ...env, FIXTURE_DATA: data },
    }
  );

describe.each([
  {
    collector: "alloy",
    name: "loki",
    schedule: "37 3 * * *",
    size: "10Gi",
    uid: 10_001,
  },
  {
    collector: "kube-state-metrics",
    name: "victoriametrics",
    schedule: "57 3 * * *",
    size: "15Gi",
    uid: 1000,
  },
])("$name durability", ({ collector, name, schedule, size, uid }) => {
  const backup = `${name}-backup`;
  const vm = name === "victoriametrics";
  let docs: readonly Resource[];
  let job: CronJobManifest["spec"];

  beforeAll(() => {
    docs = render(name);
    job = get(docs, "CronJob", backup).spec as CronJobManifest["spec"];
  });

  test("bounds eviction without changing existing local-path claims", () => {
    for (const [kind, app, replicas] of [
      ["StatefulSet", name, 1],
      [vm ? "Deployment" : "StatefulSet", collector, vm ? 1 : 2],
    ] as const) {
      expect(get(docs, kind, app).spec).toMatchObject({
        replicas,
        template: {
          spec: { terminationGracePeriodSeconds: 30, tolerations },
        },
      });
      expect(get(docs, "PodDisruptionBudget", app).spec).toEqual({
        maxUnavailable: 1,
        selector: { matchLabels: { app } },
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      });
    }
    expect(get(docs, "StatefulSet", name).spec.volumeClaimTemplates).toEqual([
      {
        metadata: { name: "data" },
        spec: {
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: size } },
        },
      },
    ]);
  });

  test("runs a read-only backup with only the required credentials and egress", () => {
    const pod = job.jobTemplate.spec.template;
    expect(job).toMatchObject({ concurrencyPolicy: "Forbid", schedule });
    expect(pod).toMatchObject({
      metadata: { labels: { app: backup } },
      spec: {
        automountServiceAccountToken: false,
        securityContext: {
          runAsGroup: uid,
          runAsNonRoot: true,
          runAsUser: uid,
        },
      },
    });
    expect(pod.spec.containers[0]).toMatchObject({
      command: ["/bin/sh", "-c"],
      env: expect.arrayContaining([
        {
          name: "RESTIC_REPOSITORY",
          value: `b2:gwkline-homelab-nas:/restic-${name}`,
        },
        { name: "RESTIC_PASSWORD_FILE", value: "/etc/restic/password" },
        ...[
          ["B2_ACCOUNT_ID", "keyID"],
          ["B2_ACCOUNT_KEY", "appKey"],
        ].map(([env, key]) => ({
          name: env,
          valueFrom: { secretKeyRef: { key, name: `${backup}-b2` } },
        })),
      ]),
      image: expect.stringMatching(
        /^docker\.io\/restic\/restic:[^@]+@sha256:[a-f0-9]{64}$/u
      ),
      volumeMounts: expect.arrayContaining([
        { mountPath: "/data", name: "data", readOnly: true },
      ]),
    });
    expect(pod.spec.volumes).toEqual(
      expect.arrayContaining([
        {
          name: "data",
          persistentVolumeClaim: {
            claimName: `data-${name}-0`,
            readOnly: true,
          },
        },
        {
          name: "restic-password",
          secret: {
            items: [{ key: "password", path: "password" }],
            secretName: `${backup}-restic`,
          },
        },
      ])
    );
    for (const [suffix, item, keys] of [
      [
        "b2",
        "backblaze-b2",
        [
          ["keyID", "key_id"],
          ["appKey", "secret_key"],
        ],
      ],
      ["restic", "restic-nas", [["password", "password"]]],
    ] as const) {
      const secret = `${backup}-${suffix}`;
      expect(get(docs, "ExternalSecret", secret).spec).toMatchObject({
        data: keys.map(([secretKey, field]) => ({
          remoteRef: { key: `${item}/${field}` },
          secretKey,
        })),
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
        target: { name: secret },
      });
    }
    const vmPorts = [{ port: 8428, protocol: "TCP" }];
    const vmSelector = {
      podSelector: { matchLabels: { app: "victoriametrics" } },
    };
    expect(get(docs, "NetworkPolicy", `${backup}-egress`).spec).toEqual({
      egress: [
        {
          ports: [
            { port: 53, protocol: "UDP" },
            { port: 53, protocol: "TCP" },
          ],
          to: [
            expect.objectContaining({ namespaceSelector: expect.any(Object) }),
          ],
        },
        {
          ports: [{ port: 443, protocol: "TCP" }],
          to: [
            {
              ipBlock: {
                cidr: "0.0.0.0/0",
                except: expect.arrayContaining(["10.0.0.0/8"]),
              },
            },
          ],
        },
        ...(vm ? [{ ports: vmPorts, to: [vmSelector] }] : []),
      ],
      podSelector: { matchLabels: { app: backup } },
      policyTypes: ["Egress"],
    });
    if (vm) {
      expect(
        get(docs, "NetworkPolicy", "allow-backup-to-victoriametrics").spec
      ).toEqual({
        ingress: [
          {
            from: [{ podSelector: { matchLabels: { app: backup } } }],
            ports: vmPorts,
          },
        ],
        ...vmSelector,
        policyTypes: ["Ingress"],
      });
    }
    expect(
      get(render("policies"), "NetworkPolicy", "agents-egress-default").spec
    ).toMatchObject({
      podSelector: {
        matchExpressions: expect.arrayContaining([
          {
            key: "app",
            operator: "NotIn",
            values: expect.arrayContaining([backup]),
          },
        ]),
      },
    });
  });

  test.each([false, true])(
    "round-trips an archive from the CronJob to the runbook (empty=%s)",
    (empty) => {
      const readme = readFileSync(
        path.join(root, "deploy", name, "README.md"),
        "utf-8"
      );
      const restore = readme
        .split("```sh\n")
        .find((block) => block.startsWith("set -eu\n"))
        ?.split("```")[0];
      const script = job.jobTemplate.spec.template.spec.containers[0].args?.[0];
      expect(restore).toBeDefined();
      expect(script).toBeDefined();
      if (restore === undefined || script === undefined) {
        throw new Error("Missing backup or restore script");
      }
      withFixture(({ source, destination, env }) => {
        const contents = `${name} synthetic data\n`;
        mkdirSync(path.join(source, "lost+found"));
        if (!empty) {
          mkdirSync(path.join(destination, "lost+found"));
        }
        if (!empty) {
          mkdirSync(path.join(source, "engine"));
          writeFileSync(path.join(source, "engine", "sample"), contents);
        }
        if (vm) {
          const snapshot = path.join(source, "snapshots", "fixture");
          mkdirSync(snapshot, { recursive: true });
          if (!empty) {
            symlinkSync("../../engine", path.join(snapshot, "engine"), "dir");
            writeFileSync(
              path.join(source, "live-only"),
              "not in the snapshot"
            );
          }
        }
        const saved = runScript(script, source, env);
        expect(saved.status, saved.stderr).toBe(0);
        expect(readFileSync(env.TRACE ?? "", "utf-8")).toBe(
          vm
            ? "create\ninit\nbackup\nforget\ndelete\n"
            : "init\nbackup\nforget\n"
        );
        rmSync(source, { recursive: true });
        const recovered = runScript(restore, destination, env);
        expect(recovered.status, recovered.stderr).toBe(0);
        expect(readdirSync(destination)).toEqual(
          empty ? [] : ["engine", "lost+found"]
        );
        if (!empty) {
          const file = path.join(destination, "engine", "sample");
          expect(readFileSync(file, "utf-8")).toBe(contents);
          expect(runScript(restore, destination, env).status).not.toBe(0);
          expect(readFileSync(file, "utf-8")).toBe(contents);
        }
      });
    }
  );

  test("archive errors do not publish or prune a backup", () => {
    const script = job.jobTemplate.spec.template.spec.containers[0].args?.[0];
    if (script === undefined) {
      throw new Error("Missing backup script");
    }
    withFixture(({ source, env }) => {
      rmSync(source, { recursive: true });
      expect(runScript(script, source, env).status).not.toBe(0);
      expect(readFileSync(env.TRACE ?? "", "utf-8")).toBe(
        vm ? "create\ninit\nbackup\ndelete\n" : "init\nbackup\n"
      );
      if (vm) {
        writeFileSync(env.TRACE ?? "", "");
        expect(
          runScript(script, source, {
            ...env,
            VM_RESPONSE: '{"status":"error"}',
          }).status
        ).not.toBe(0);
        expect(readFileSync(env.TRACE ?? "", "utf-8")).toBe("create\n");
      }
    });
  });
});
