import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop-backup-b2";
const namespace = "hermes-desktop";
const backup = "hermes-desktop-backup-b2";
const drill = "hermes-desktop-restore-drill-b2";

interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly data?: Record<string, string>;
  readonly spec?: Record<string, unknown>;
}

const render = (directory: string) =>
  parseAllDocuments(
    execFileSync("kubectl", ["kustomize", directory], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
    })
  ).map((document) => {
    expect(document.errors).toStrictEqual([]);
    return document.toJS() as Resource;
  });

it("renders the suspended B2-only trial without adding it to either deploy path", () => {
  const docs = render(trial);
  const get = (kind: string, name: string) =>
    docs.find((doc) => doc.kind === kind && doc.metadata.name === name);
  expect(docs.map(({ kind }) => kind).toSorted()).toStrictEqual([
    "ConfigMap",
    "CronJob",
    "CronJob",
    "NetworkPolicy",
    "NetworkPolicy",
  ]);
  const helper = docs.find(({ kind }) => kind === "ConfigMap");
  expect(helper?.metadata.name).toMatch(/^hermes-desktop-snapshot-b2-/u);
  expect(Object.keys(helper?.data ?? {}).toSorted()).toStrictEqual([
    "snapshot_policy.py",
    "sqlite-backup-b2.py",
    "verify-restore-b2.py",
  ]);

  const securityContext = {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    readOnlyRootFilesystem: true,
  };
  const offsite = "hermes-backup-offsite";
  const restic = {
    env: [
      { name: "RESTIC_CACHE_DIR", value: "/tmp/cache" },
      ...[
        ["RESTIC_REPOSITORY", "repository"],
        ["B2_ACCOUNT_ID", "keyID"],
        ["B2_ACCOUNT_KEY", "appKey"],
      ].map(([name, key]) => ({
        name,
        valueFrom: { secretKeyRef: { key, name: offsite } },
      })),
    ],
    image:
      "docker.io/restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a",
    securityContext,
  };
  const python = {
    image:
      "nousresearch/hermes-agent@sha256:9f8dd7b15c93167a77a9fc0b72eca822d1ff35c322f5cdd0381c3bb18ca3d312",
    securityContext,
  };
  const commonVolumes = [
    { configMap: { name: helper?.metadata.name }, name: "helper" },
    { emptyDir: { sizeLimit: "1Gi" }, name: "scratch" },
    {
      name: "offsite-password",
      secret: {
        items: [{ key: "password", path: "password" }],
        secretName: offsite,
      },
    },
  ];
  for (const name of [backup, drill]) {
    const isBackup = name === backup;
    expect(get("CronJob", name)).toMatchObject({
      metadata: { namespace },
      spec: {
        concurrencyPolicy: "Forbid",
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 10_800,
            backoffLimit: 2,
            template: {
              metadata: { labels: { app: name } },
              spec: {
                automountServiceAccountToken: false,
                containers: isBackup
                  ? [
                      {
                        ...restic,
                        args: [
                          expect.stringContaining(
                            "backup --quiet --host hermes-desktop --tag hermes-state --tag b2-only --limit-upload 4000 /snapshot/state"
                          ),
                        ],
                      },
                    ]
                  : [
                      {
                        ...python,
                        args: ["--restore-dir", "/restore/snapshot/state"],
                        command: [
                          "python",
                          "-B",
                          "/backup/verify-restore-b2.py",
                        ],
                      },
                    ],
                initContainers: isBackup
                  ? [
                      {
                        ...python,
                        args: [
                          "--source",
                          "/source",
                          "--output",
                          "/snapshot/state",
                        ],
                        command: [
                          "python",
                          "-B",
                          "/backup/sqlite-backup-b2.py",
                        ],
                        volumeMounts: expect.arrayContaining([
                          {
                            mountPath: "/source",
                            name: "state",
                            readOnly: true,
                          },
                        ]),
                      },
                    ]
                  : [
                      {
                        ...restic,
                        args: [
                          "--password-file",
                          "/secrets/offsite/password",
                          "restore",
                          "latest",
                          "--host",
                          "hermes-desktop",
                          "--tag",
                          "hermes-state,b2-only",
                          "--verify",
                          "--target",
                          "/restore",
                        ],
                      },
                    ],
                ...(isBackup
                  ? {
                      nodeSelector: {
                        "kubernetes.io/hostname": "gkline-desktop",
                      },
                    }
                  : {}),
                restartPolicy: "Never",
                securityContext: {
                  runAsGroup: 10_000,
                  runAsNonRoot: true,
                  runAsUser: 10_000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: isBackup
                  ? [
                      {
                        name: "state",
                        persistentVolumeClaim: {
                          claimName: "hermes-desktop-state",
                          readOnly: true,
                        },
                      },
                      commonVolumes[0],
                      { emptyDir: { sizeLimit: "8Gi" }, name: "snapshot" },
                      ...commonVolumes.slice(1),
                    ]
                  : [
                      { emptyDir: { sizeLimit: "8Gi" }, name: "restore" },
                      ...commonVolumes,
                    ],
              },
            },
          },
        },
        schedule: "15 2 * * *",
        startingDeadlineSeconds: 3600,
        suspend: true,
        timeZone: "Etc/UTC",
      },
    });
    expect(get("NetworkPolicy", name)).toStrictEqual({
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name, namespace },
      spec: {
        egress: [
          {
            ports: [
              { port: 53, protocol: "UDP" },
              { port: 53, protocol: "TCP" },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
                },
                podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
              },
            ],
          },
          {
            ports: [{ port: 443, protocol: "TCP" }],
            to: [
              {
                ipBlock: {
                  cidr: "0.0.0.0/0",
                  except: [
                    "10.0.0.0/8",
                    "127.0.0.0/8",
                    "172.16.0.0/12",
                    "192.168.0.0/16",
                    "169.254.0.0/16",
                    "100.64.0.0/10",
                  ],
                },
              },
            ],
          },
        ],
        podSelector: { matchLabels: { app: name } },
        policyTypes: ["Egress"],
      },
    });
  }
  expect(JSON.stringify(docs)).not.toMatch(/\bNAS\b/iu);
  expect(JSON.stringify(get("CronJob", drill))).not.toContain(
    "hermes-desktop-state"
  );
  expect(Object.keys(deployerTargets)).not.toContain(trial);
  expect(
    render("clusters/home").filter(({ metadata }) =>
      [backup, drill, helper?.metadata.name].includes(metadata.name)
    )
  ).toStrictEqual([]);
  expect(render("deploy/hermes/trial/desktop")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "CronJob",
        metadata: { name: "hermes-desktop-backup", namespace },
      }),
      expect.objectContaining({
        kind: "PersistentVolume",
        metadata: { name: "hermes-desktop-backup-nas" },
      }),
      expect.objectContaining({
        kind: "PersistentVolumeClaim",
        metadata: { name: "hermes-desktop-backup-nas", namespace },
      }),
    ])
  );
});

it("stages both profiles without excluded data and fails closed on unsafe snapshots or restores", () => {
  const fixture = String.raw`
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
    root = Path(tmp)
    volume = root / "volume"
    state = volume / "state"
    homelab = state / "profiles/homelab"
    homelab.mkdir(parents=True)
    target = root / "snapshot"
    backup = [sys.executable, "-B", sys.argv[1], "--source", str(volume), "--output", str(target)]
    verify = [sys.executable, "-B", sys.argv[2], "--restore-dir", str(target)]

    def run(command, code, message=""):
        result = subprocess.run(command, capture_output=True, text=True, check=False)
        assert result.returncode == code, result
        assert message in (result.stdout if code == 0 else result.stderr), result
        assert "synthetic contents" not in result.stdout + result.stderr, result

    def failed_backup(message):
        run(backup, 1, message)
        assert not target.exists() and not list(root.glob(".hermes-stage-*"))

    run(verify, 1, "state directory is missing")
    failed_backup("marker is missing or invalid")
    (volume / ".hermes-state").write_text("hermes-desktop\n")
    failed_backup("both Hermes profiles")

    for index, db in enumerate((state / "state.db", homelab / "state.db", homelab / "memory.sqlite3")):
        writer = stack.enter_context(closing(sqlite3.connect(db)))
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE messages (content TEXT)")
        writer.execute("INSERT INTO messages VALUES (?)", (f"fixture-{index}",))
        writer.commit()
        assert db.with_suffix(db.suffix + "-wal").stat().st_size > 0

    excluded = (
        "auth.json", "auth.json.old", ".env", ".env.local", "mcp-tokens", "credentials",
        ".credentials", "credentials.json", "tokens", "tokens.json", "oauth", "netrc",
        ".netrc", "id_rsa", "id_ed25519.pub", "a.key", "a.pem", "a.p12", "a.pfx",
        "a.secret", "a.token", "logs", "log", "a.log", "a.log.1", "disk-reserve",
        ".disk-reserve", "reserve", ".reserve", "reserve.img", "disk-reserve.bin",
        "free.reserve", ".git", ".venv", "cache", "caches", "home", "lost+found",
        "node_modules", "photon", "runtime", "snapshots", "tmp", "temp", ".tmp",
        "a.tmp", "a.swp", "a.swo", "a.pid", "a.sock", "a.lock",
        "other-journal", "other-shm", "other-wal",
    )
    nested = homelab / "nested"
    nested.mkdir()
    for name in excluded:
        (nested / name).write_text("synthetic contents")
    (state / "credentials").mkdir()
    (state / "credentials" / "arbitrary").write_text("synthetic contents")
    (state / "skill.md").write_text("fixture skill")
    (state / "symlink").symlink_to(nested / "auth.json")

    damaged = state / "damaged.sqlite"
    damaged.write_bytes(b"SQLite format 3\0" + bytes(64))
    failed_backup("Hermes snapshot failed")
    damaged.unlink()

    run(backup, 0)
    assert (target / "skill.md").read_text() == "fixture skill"
    assert not (target / "symlink").exists()
    for name in excluded:
        assert not list(target.rglob(name)), name
    for index, relative in enumerate(("state.db", "profiles/homelab/state.db", "profiles/homelab/memory.sqlite3")):
        with closing(sqlite3.connect((target / relative).as_uri() + "?mode=ro", uri=True)) as reader:
            assert reader.execute("PRAGMA journal_mode").fetchone() == ("delete",)
            assert reader.execute("SELECT content FROM messages").fetchone() == (f"fixture-{index}",)

    run(verify, 0, "both profiles present, 3 SQLite databases checked")
    for name in ("auth.json", "backup.pem", "process.log.1", "reserve.img", "worker.pid"):
        injected = target / "profiles/homelab" / name
        injected.write_text("synthetic contents")
        run(verify, 1, "excluded entry")
        injected.unlink()
    injected_dir = target / "profiles/homelab/mcp-tokens"
    injected_dir.mkdir()
    run(verify, 1, "excluded entry")
    injected_dir.rmdir()
    (target / "broken.db").write_bytes(b"SQLite format 3\0" + bytes(64))
    run(verify, 1, "Hermes restore drill failed")
    (target / "broken.db").unlink()
    (target / "profiles/homelab/state.db").unlink()
    run(verify, 1, "both Hermes profiles")
`;

  execFileSync(
    "python3",
    [
      "-c",
      fixture,
      path.join(trial, "sqlite-backup-b2.py"),
      path.join(trial, "verify-restore-b2.py"),
    ],
    { cwd: root, encoding: "utf-8" }
  );
});
