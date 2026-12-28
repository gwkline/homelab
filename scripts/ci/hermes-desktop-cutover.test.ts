import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";

import { expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop";
const namespace = "hermes-desktop";
const backup = "hermes-desktop-backup";
const nas = "hermes-desktop-backup-nas";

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

it("preserves committed WAL contents in both databases and publishes no partial output", () => {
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
    command = [sys.executable, sys.argv[1], "--source", str(volume), "--output", str(target)]
    marker = volume / ".hermes-state"
    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 1, result
    assert "marker is missing or invalid" in result.stderr, result
    assert not target.exists()
    marker.write_text("hermes-desktop\n")
    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 1 and "both Hermes profiles" in result.stderr, result
    assert not target.exists()

    for index, directory in enumerate((state, homelab)):
        db = directory / "state.db"
        writer = stack.enter_context(closing(sqlite3.connect(db)))
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE messages (content TEXT)")
        writer.execute("INSERT INTO messages VALUES (?)", (f"fixture-profile-{index}",))
        writer.commit()
        assert db.with_suffix(".db-wal").stat().st_size > 0
    (state / ".env").write_text("FIXTURE_ONLY=excluded\n")
    (state / "skills.md").write_text("fixture skill")

    damaged = state / "damaged.sqlite"
    damaged.write_bytes(b"SQLite format 3\0" + bytes(64))
    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 1 and not target.exists(), result
    assert not list(root.glob(".hermes-stage-*"))
    damaged.unlink()

    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 0, result
    assert not (target / ".env").exists()
    assert (target / "skills.md").read_text() == "fixture skill"
    assert not list(target.rglob("*-wal")) and not list(target.rglob("*-shm"))
    for index, relative in enumerate(("state.db", "profiles/homelab/state.db")):
        with closing(sqlite3.connect((target / relative).as_uri() + "?mode=ro", uri=True)) as reader:
            assert reader.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert reader.execute("SELECT content FROM messages").fetchall() == [(f"fixture-profile-{index}",)]
    print("Both profile snapshots passed integrity_check and preserved committed WAL rows")
`;
  const result = spawnSync(
    "python3",
    ["-c", fixture, path.join(root, trial, "sqlite-backup.py")],
    { encoding: "utf-8" }
  );
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "Both profile snapshots passed integrity_check and preserved committed WAL rows"
  );
});

it("renders the suspended backup and operator cron limits outside the active deployment", () => {
  const docs = render(trial);
  const get = (kind: string, name: string) => {
    const resource = docs.find(
      (entry) => entry.kind === kind && entry.metadata.name === name
    );
    if (!resource) {
      throw new Error(`Missing ${kind}/${name} in the Hermes trial`);
    }
    return resource;
  };
  expect(get("PersistentVolume", nas).spec).toMatchObject({
    claimRef: { name: nas, namespace },
    local: { path: "/srv/nas/hermes-desktop" },
    persistentVolumeReclaimPolicy: "Retain",
    storageClassName: "",
  });
  expect(get("PersistentVolumeClaim", nas).spec).toMatchObject({
    storageClassName: "",
    volumeName: nas,
  });
  const helper = docs.find(({ metadata }) =>
    metadata.name.startsWith("hermes-desktop-snapshot-")
  );
  expect(helper?.data?.["sqlite-backup.py"]).toContain("reader.backup(writer");
  const digestPin = expect.stringMatching(/@sha256:[0-9a-f]{64}$/u);
  expect(get("CronJob", backup)).toMatchObject({
    metadata: { namespace },
    spec: {
      concurrencyPolicy: "Forbid",
      jobTemplate: {
        spec: {
          template: {
            metadata: { labels: { app: backup } },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  args: [
                    expect.stringContaining(
                      "backup --quiet --host hermes-desktop --tag hermes-state --limit-upload 4000 /snapshot/state"
                    ),
                  ],
                  image: digestPin,
                  name: "restic",
                },
              ],
              initContainers: [
                {
                  args: ["--source", "/source", "--output", "/snapshot/state"],
                  command: ["python", "/backup/sqlite-backup.py"],
                  image: digestPin,
                  volumeMounts: expect.arrayContaining([
                    { mountPath: "/source", name: "state", readOnly: true },
                  ]),
                },
              ],
              nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
              volumes: expect.arrayContaining([
                expect.objectContaining({
                  configMap: { name: helper?.metadata.name },
                  name: "helper",
                }),
                expect.objectContaining({
                  name: "nas",
                  persistentVolumeClaim: { claimName: nas },
                }),
              ]),
            },
          },
        },
      },
      schedule: "15 2 * * *",
      suspend: true,
      timeZone: "Etc/UTC",
    },
  });
  const policy = get("ConfigMap", "hermes-desktop-cron-policy");
  expect(parse(policy.data?.["policy.yaml"] ?? "")).toMatchObject({
    cheapModel: {
      baseURL: "http://chat-model.agents.svc.cluster.local:8080/v1",
      model: "qwen3:8b",
    },
    defaults: {
      disableCatchUp: true,
      fallbackToPaidProvider: false,
      laptopDuplicate: "pause-and-drain-before-resuming-server",
      maxOutputTokens: 256,
      paidSpendCapsUSD: { daily: 0, monthly: 0 },
      preferredMode: "NO-AGENT",
      startPaused: true,
    },
  });
  expect(JSON.stringify(docs)).not.toMatch(/\.ts\.net/u);
  expect(Object.keys(deployerTargets)).not.toContain(trial);
  expect(
    render("clusters/home").filter(
      ({ metadata }) =>
        metadata.name.includes("hermes-desktop") ||
        metadata.namespace === namespace
    )
  ).toStrictEqual([]);
});
