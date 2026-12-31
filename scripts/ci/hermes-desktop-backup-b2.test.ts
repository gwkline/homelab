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
    "extra-paths.txt",
    "snapshot_policy.py",
    "sqlite-backup-b2.py",
    "startup_policy.py",
    "verify-restore-b2.py",
  ]);
  expect(helper?.data?.["extra-paths.txt"]).not.toMatch(/^\s*[^#\s]/mu);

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
                          "test -d /snapshot/state\nrestic --password-file /secrets/offsite/password \\\n  backup --quiet --host hermes-desktop --tag hermes-state --tag b2-only --limit-upload 4000 /snapshot/state\n",
                        ],
                        command: ["/bin/sh", "-ec"],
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
                        volumeMounts: [
                          {
                            mountPath: "/restore",
                            name: "restore",
                            readOnly: true,
                          },
                          {
                            mountPath: "/backup",
                            name: "helper",
                            readOnly: true,
                          },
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
                          "--no-lock",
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
                        command: ["restic"],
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
  expect(JSON.stringify(docs)).not.toContain("storage.internal");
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
}, 20_000);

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
    inventory = root / "inventory.txt"
    inventory.write_text(
        "default skill.md\n"
        "homelab memory.sqlite3\nhomelab nested/notes.md\n"
    )
    backup = [sys.executable, "-B", sys.argv[1], "--source", str(volume), "--output", str(target), "--inventory", str(inventory)]
    verify = [sys.executable, "-B", sys.argv[2], "--restore-dir", str(target), "--inventory", str(inventory)]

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

    for directory in (state, homelab):
        (directory / "config.yaml").write_text('{"model":{"provider":"openai-codex"}}')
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
        "auth.json-old", "mcp-tokens.backup", "credentials.json.old",
        "service.pem.bak", "disk-reserve.old", "socket.lock.bak",
    )
    nested = homelab / "nested"
    nested.mkdir()
    (nested / "notes.md").write_text("reviewed fixture")
    for name in excluded:
        (nested / name).write_text("synthetic contents")
    (state / "credentials").mkdir()
    (state / "credentials" / "arbitrary").write_text("synthetic contents")
    (state / "skill.md").write_text("fixture skill")
    (state / "symlink").symlink_to(nested / "auth.json")
    failed_backup('Unlisted state paths: "symlink"')
    (state / "symlink").unlink()
    (homelab / "unreviewed.md").write_text("synthetic contents")
    failed_backup('Unlisted state paths: "profiles/homelab/unreviewed.md"')
    (homelab / "unreviewed.md").unlink()

    reviewed = inventory.read_text()
    for name in excluded[-6:]:
        inventory.write_text(reviewed + "homelab nested/" + name + "\n")
        failed_backup("Inventory lists an excluded path")
    inventory.write_text(reviewed + "homelab ../out-of-profile\n")
    failed_backup("Invalid inventory path")
    inventory.write_text(reviewed)

    damaged = state / "damaged.sqlite"
    damaged.write_bytes(b"SQLite format 3\0" + bytes(64))
    inventory.write_text(reviewed + "default damaged.sqlite\n")
    failed_backup("Hermes snapshot failed")
    damaged.unlink()
    inventory.write_text(reviewed)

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
    for name in ("auth.json", "backup.pem", "process.log.1", "reserve.img", "worker.pid", *excluded[-6:]):
        injected = target / "profiles/homelab" / name
        injected.write_text("synthetic contents")
        run(verify, 1, "excluded entry")
        injected.unlink()
    injected_dir = target / "profiles/homelab/mcp-tokens"
    injected_dir.mkdir()
    run(verify, 1, "excluded entry")
    injected_dir.rmdir()
    unexpected = target / "unreviewed.md"
    unexpected.write_text("synthetic contents")
    run(verify, 1, 'Unlisted state paths: "unreviewed.md"')
    unexpected.unlink()
    extra_db = target / "profiles/homelab/memory.sqlite3"
    valid_db = extra_db.read_bytes()
    extra_db.write_bytes(b"SQLite format 3\0" + bytes(64))
    run(verify, 1, "Hermes restore drill failed")
    extra_db.write_bytes(valid_db)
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
}, 20_000);

it("backs up cleanly closed WAL-mode databases from read-only profile directories", () => {
  const fixture = String.raw`
import os
import runpy
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    volume = root / "volume"
    state = volume / "state"
    homelab = state / "profiles/homelab"
    homelab.mkdir(parents=True)
    (volume / ".hermes-state").write_text("hermes-desktop\n")
    profiles = (state, homelab)
    for index, directory in enumerate(profiles):
        (directory / "config.yaml").write_text('{"model":{"provider":"openai-codex"}}')
        path = directory / "state.db"
        with closing(sqlite3.connect(path)) as db:
            assert db.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
            db.execute("CREATE TABLE sessions (turn_started_at INTEGER)")
            db.execute("INSERT INTO sessions VALUES (?)", (index,))
            db.commit()
        assert not list(directory.glob("state.db-*"))
        path.chmod(0o444)
        directory.chmod(0o555)

    target = root / "snapshot"
    try:
        if os.geteuid() != 0:
            for directory in profiles:
                assert not os.access(directory, os.W_OK)
        result = subprocess.run(
            [sys.executable, "-B", sys.argv[1], "--source", volume, "--output", target],
            capture_output=True, text=True,
        )
        assert result.returncode == 0, result
        result = subprocess.run(
            [sys.executable, "-B", sys.argv[2], "--restore-dir", target],
            capture_output=True, text=True,
        )
        assert result.returncode == 0, result
        for index, path in enumerate((target / "state.db", target / "profiles/homelab/state.db")):
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                assert db.execute("PRAGMA journal_mode").fetchone() == ("delete",)
                assert db.execute("SELECT turn_started_at FROM sessions").fetchone() == (index,)
        for directory in profiles:
            assert not list(directory.glob("state.db-*"))

        backup_script = Path(sys.argv[1]).absolute()
        sys.path.insert(0, str(backup_script.parent))
        publish = runpy.run_path(str(backup_script))["publish_snapshot"]
        seen = set()
        original_open = Path.open
        original_connect = sqlite3.connect
        sources = {directory / "state.db" for directory in profiles}
        live_uris = {path.as_uri() + "?mode=ro" for path in sources}

        def open_once(path, *args, **kwargs):
            if path in sources:
                assert path not in seen, "idle-WAL fallback reopened the live pathname"
                seen.add(path)
            return original_open(path, *args, **kwargs)

        def read_only(path, *args, **kwargs):
            if path in live_uris:
                err = sqlite3.OperationalError("attempt to write a readonly database")
                err.sqlite_errorcode = sqlite3.SQLITE_READONLY
                raise err
            return original_connect(path, *args, **kwargs)

        fallback = root / "fallback"
        with patch.object(Path, "open", open_once), patch.object(sqlite3, "connect", read_only):
            publish(volume, fallback, backup_script.with_name("extra-paths.txt"))
        assert seen == sources
        subprocess.run([sys.executable, "-B", sys.argv[2], "--restore-dir", fallback], check=True, capture_output=True)
    finally:
        for directory in profiles:
            directory.chmod(0o755)
`;
  execFileSync(
    "python3",
    [
      "-B",
      "-c",
      fixture,
      path.join(trial, "sqlite-backup-b2.py"),
      path.join(trial, "verify-restore-b2.py"),
    ],
    { cwd: root, encoding: "utf-8" }
  );
});

it("rejects restores with incompatible configs and session schemas in either profile", () => {
  const fixture = String.raw`
import ast
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

backup_script, verify_script, canonical = map(Path, sys.argv[1:])

def definitions(path):
    return {
        node.name if isinstance(node, ast.FunctionDef) else node.targets[0].id: ast.dump(node)
        for node in ast.parse(path.read_text()).body
        if isinstance(node, (ast.FunctionDef, ast.Assign))
    }

startup = definitions(verify_script.with_name("startup_policy.py"))
gate = definitions(canonical)
assert set(startup) - set(gate) == {"check_session_schema"}
assert all(gate[name] == code for name, code in startup.items() if name in gate and name != "check_jobs")

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    volume = root / "volume"
    state = volume / "state"
    homelab = state / "profiles/homelab"
    homelab.mkdir(parents=True)
    (volume / ".hermes-state").write_text("hermes-desktop\n")
    target = root / "snapshot"
    backup = [sys.executable, "-B", backup_script, "--source", volume, "--output", target]
    restored = root / "restored"
    verify = [sys.executable, "-B", verify_script, "--restore-dir", restored]
    safe_config = '{"model":{"provider":"openai-codex"}}'
    for directory in (state, homelab):
        (directory / "config.yaml").write_text(safe_config)
        with closing(sqlite3.connect(directory / "state.db")) as db:
            db.execute("CREATE TABLE sessions (turn_started_at INTEGER, flag INTEGER)")
            db.execute("CREATE INDEX session_flag ON sessions(flag)")
            db.execute("CREATE INDEX session_turn ON sessions(turn_started_at)")
            db.execute("INSERT INTO sessions VALUES (1, 2)")
            db.commit()

    def check(command, message=None):
        result = subprocess.run(command, capture_output=True, text=True)
        if message is None:
            assert result.returncode == 0, result
        else:
            assert result.returncode == 1 and message in result.stderr, result
        assert "sensitive fixture" not in result.stderr + result.stdout

    def check_restore(message=None):
        shutil.copytree(state, restored)
        paths = sorted(path.relative_to(restored).as_posix() for path in restored.rglob("*") if path.is_file())
        (restored / ".snapshot-manifest.json").write_text(json.dumps(paths))
        check(verify, message)
        shutil.rmtree(restored)

    check_restore()
    for directory in (state, homelab):
        config = directory / "config.yaml"
        config.unlink()
        check_restore("config.yaml and state.db")
        check(backup, "config.yaml and state.db")
        assert not target.exists()
        config.write_text("")
        check_restore("Hermes restore drill failed")
        check(backup, "Hermes snapshot failed")
        assert not target.exists()
        config.write_text('{"model":{"provider":"openai-codex","fallback":"sensitive fixture"}}')
        check_restore("fallback providers and models are not allowed")
        config.write_text('{"model":{"provider":"openai-codex","api-key":"sensitive fixture"}}')
        check_restore("paid provider API key fields are not allowed")
        config.write_text(safe_config)

    for jobs in (state / "jobs.json", homelab / "cron/jobs.json"):
        jobs.parent.mkdir(exist_ok=True)
        jobs.write_text('[{"enabled":false}]')
        check_restore()
        check(backup)
        shutil.rmtree(target)
        jobs.unlink()
        if jobs.parent.name == "cron":
            jobs.parent.rmdir()

    profile_db = homelab / "state.db"
    with closing(sqlite3.connect(profile_db)) as db:
        db.execute("ALTER TABLE sessions RENAME COLUMN turn_started_at TO unavailable")
    check_restore("sessions.turn_started_at is missing")
    check(backup, "sessions.turn_started_at is missing")
    assert not target.exists()

    with closing(sqlite3.connect(profile_db)) as db:
        db.execute("ALTER TABLE sessions RENAME COLUMN unavailable TO turn_started_at")
        db.execute("PRAGMA writable_schema=ON")
        db.execute("""
            UPDATE sqlite_master
            SET sql = 'CREATE INDEX session_flag ON sessions(turn_started_at)'
            WHERE name = 'session_flag'
        """)
        db.commit()
    with closing(sqlite3.connect(profile_db)) as db:
        assert any(row[1] == "turn_started_at" for row in db.execute("PRAGMA table_info(sessions)"))
        assert db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
    check_restore("SQLite integrity check failed")
    check(backup, "SQLite integrity check failed")
    assert not target.exists()
`;
  execFileSync(
    "python3",
    [
      "-c",
      fixture,
      path.join(trial, "sqlite-backup-b2.py"),
      path.join(trial, "verify-restore-b2.py"),
      "deploy/hermes/trial/desktop/check-rehearsal.py",
    ],
    { cwd: root, encoding: "utf-8" }
  );
});

it.each([
  ["fails closed on hard links", "hard links"],
  ["fails closed on partial snapshots", "partial snapshots"],
  ["stages well-formed jobs and reports only counts", "jobs"],
  [
    "skips unreadable excluded trees but rejects unreadable allowed files and hard links",
    "permissions",
  ],
  ["rejects SQLite path swaps during connection", "SQLite swaps"],
])("%s", (_description, scenario) => {
  const fixture = String.raw`
import json
import os
import runpy
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

backup_script, verify_script = map(Path, sys.argv[1:3])
scenario = sys.argv[3]

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    volume = root / "volume"
    state = volume / "state"
    homelab = state / "profiles/homelab"
    homelab.mkdir(parents=True)
    (volume / ".hermes-state").write_text("hermes-desktop\n")
    inventory = root / "inventory.txt"
    inventory.write_text("")
    target = root / "snapshot"
    backup = [sys.executable, "-B", backup_script, "--inventory", inventory, "--source", volume, "--output", target]
    verify = [sys.executable, "-B", verify_script, "--inventory", inventory, "--restore-dir", target]
    safe_config = '{"model":{"provider":"openai-codex"}}'
    for directory in (state, homelab):
        (directory / "config.yaml").write_text(safe_config)
        with closing(sqlite3.connect(directory / "state.db")) as db:
            db.execute("CREATE TABLE sessions (turn_started_at INTEGER)")
            db.commit()

    def run(command, message=None):
        result = subprocess.run(command, capture_output=True, text=True)
        assert result.returncode == (0 if message is None else 1), result
        if message is not None:
            assert message in result.stderr, result
        assert "synthetic marker" not in result.stdout + result.stderr, result
        return result.stdout

    def reject_backup(message):
        run(backup, message)
        assert not target.exists()
        assert not list(root.glob(".hermes-stage-*"))

    if scenario == "hard links":
        config = homelab / "config.yaml"
        excluded = homelab / "credentials"
        excluded.mkdir()
        auth = excluded / "auth.json"
        config.write_text('{"model":{"provider":"openai-codex"},"fixture":"synthetic marker"}')
        auth.hardlink_to(config)
        reject_backup('Hard-linked state file: "profiles/homelab/config.yaml"')

        # Simulate two paths to one inode on a mount that reports just one link.
        auth.unlink()
        jobs = homelab / "jobs.json"
        jobs.hardlink_to(config)
        sys.path.insert(0, str(backup_script.absolute().parent))
        from snapshot_policy import scan_files
        original = Path.lstat
        def single_count(path, **kwargs):
            result = original(path, **kwargs)
            return SimpleNamespace(st_mode=result.st_mode, st_dev=result.st_dev, st_ino=result.st_ino, st_nlink=1)

        with patch.object(Path, "lstat", single_count):
            try:
                scan_files(state, inventory)
            except ValueError as error:
                assert str(error) in {
                    'Hard-linked state file: "profiles/homelab/config.yaml"',
                    'Hard-linked state file: "profiles/homelab/jobs.json"',
                }, error
            else:
                raise AssertionError("aliased inode passed the metadata scan")

        jobs.unlink()
        config.write_text(safe_config)
        auth.write_text("synthetic marker")
        for name in ("service.pem.bak", "process.log.1", "disk-reserve.old", "worker.pid"):
            (homelab / name).write_text("synthetic marker")
        run(backup)
        assert not (target / "profiles/homelab/credentials").exists()
        assert not any(path.name in {"service.pem.bak", "process.log.1", "disk-reserve.old", "worker.pid"}
                       for path in target.rglob("*"))
        run(verify)
        outside = root / "outside"
        outside.hardlink_to(target / "profiles/homelab/config.yaml")
        run(verify, 'Hard-linked state file: "profiles/homelab/config.yaml"')
    elif scenario == "partial snapshots":
        inventory.write_text("default notes.md\n")
        note = state / "notes.md"
        reject_backup('Missing inventoried state paths: "notes.md"')
        note.write_text("synthetic marker")
        jobs = state / "jobs.json"
        jobs.write_text('[{"enabled":false}]')
        manifest_name = ".snapshot-manifest.json"
        (state / manifest_name).write_text("[]")
        reject_backup('Unlisted state paths: ".snapshot-manifest.json"')
        (state / manifest_name).unlink()
        run(backup)
        manifest = target / manifest_name
        paths = json.loads(manifest.read_text())
        assert paths == [
            "config.yaml", "jobs.json", "notes.md", "profiles/homelab/config.yaml",
            "profiles/homelab/state.db", "state.db",
        ]
        run(verify)
        (target / "notes.md").unlink()
        run(verify, 'Missing inventoried state paths: "notes.md"')
        (target / "notes.md").write_text("synthetic marker")
        (target / "jobs.json").unlink()
        run(verify, "Snapshot manifest does not match restored file set")
        (target / "jobs.json").write_text('[{"enabled":false}]')
        (target / "profiles/homelab/jobs.json").write_text('[{"enabled":false}]')
        run(verify, "Snapshot manifest does not match restored file set")
        (target / "profiles/homelab/jobs.json").unlink()
        manifest.unlink()
        run(verify, "Snapshot manifest is missing")
    elif scenario == "jobs":
        jobs = [directory / name for directory in (state, homelab) for name in ("jobs.json", "cron/jobs.json")]
        contents = [
            '[{"enabled":true,"name":"synthetic marker"}]',
            '{"jobs":[{"enabled":false,"paused":false}]}',
            '[{"enabled":false},{}]',
            '{"jobs":[]}',
        ]
        for path, value in zip(jobs, contents):
            path.parent.mkdir(exist_ok=True)
            path.write_text(value)
        run(backup)
        assert run(verify).endswith("4 cron jobs (3 not paused or disabled)\n")
        for path, value in zip(jobs, contents):
            assert (target / path.relative_to(state)).read_text() == value
        malformed = (
            ("[{", "Expecting property name"),
            ('{"jobs":{}}', "expected a list of cron jobs"),
            ("[false]", "expected a cron job object"),
            ('[{"enabled":"synthetic marker"}]', "expected boolean cron job flags"),
            ('[{"status":false}]', "expected text cron job states"),
        )
        for value, message in malformed:
            (target / "jobs.json").write_text(value)
            run(verify, message)
        shutil.rmtree(target)
        for value, message in malformed:
            jobs[0].write_text(value)
            reject_backup(message)
        for path in jobs:
            path.write_text("[]")
        run(backup)
        assert run(verify).endswith("0 cron jobs (0 not paused or disabled)\n")
    else:
        sys.path.insert(0, str(backup_script.absolute().parent))
        publish = runpy.run_path(str(backup_script))["publish_snapshot"]
        if scenario == "permissions":
            logs = homelab / "logs"
            logs.mkdir()
            config = homelab / "config.yaml"
            alias = logs / "archived"
            alias.hardlink_to(config)
            original_iterdir = Path.iterdir
            def iterdir(path):
                if path == logs:
                    raise PermissionError("excluded tree must not be read")
                return original_iterdir(path)
            try:
                logs.chmod(0)
                if os.geteuid() != 0:
                    assert not os.access(logs, os.R_OK)
                    reject_backup('Hard-linked state file: "profiles/homelab/config.yaml"')
                with patch.object(Path, "iterdir", iterdir):
                    try:
                        publish(volume, target, inventory)
                    except ValueError as error:
                        assert str(error) == 'Hard-linked state file: "profiles/homelab/config.yaml"', error
                    else:
                        raise AssertionError("hard link inside excluded directory was accepted")
                    logs.chmod(0o700)
                    alias.unlink()
                    alias.write_text("synthetic marker")
                    logs.chmod(0)
                    publish(volume, target, inventory)
                assert not (target / "profiles/homelab/logs").exists()
                run(verify)
                shutil.rmtree(target)
                config.chmod(0)
                if os.geteuid() != 0:
                    reject_backup("cannot copy or validate state")
            finally:
                logs.chmod(0o700)
                config.chmod(0o600)
        elif scenario == "SQLite swaps":
            database = homelab / "state.db"
            alternate = root / "alternate.db"
            parked = root / "original.db"
            with closing(sqlite3.connect(alternate)) as db:
                db.execute("CREATE TABLE sessions (turn_started_at INTEGER)")
                db.execute("INSERT INTO sessions VALUES (2)")
                db.commit()
            connect = sqlite3.connect
            for swap_back in (True, False):
                def swapped(path, *args, **kwargs):
                    if path != database.as_uri() + "?mode=ro":
                        return connect(path, *args, **kwargs)
                    database.rename(parked)
                    alternate.rename(database)
                    try:
                        return connect(path, *args, **kwargs)
                    finally:
                        if swap_back:
                            database.rename(alternate)
                            parked.rename(database)
                try:
                    with patch.object(sqlite3, "connect", swapped):
                        publish(volume, target, inventory)
                except ValueError as error:
                    message = "SQLite source changed while opening" if swap_back else "State file changed"
                    assert message in str(error), error
                    assert not target.exists()
                else:
                    raise AssertionError("swapped database was published")
                finally:
                    if not swap_back and parked.exists():
                        database.rename(alternate)
                        parked.rename(database)
            run(backup)
            run(verify)
`;
  execFileSync(
    "python3",
    [
      "-B",
      "-c",
      fixture,
      path.join(trial, "sqlite-backup-b2.py"),
      path.join(trial, "verify-restore-b2.py"),
      scenario,
    ],
    { cwd: root, encoding: "utf-8" }
  );
});

it("discovers a populated Hermes 1.0.6-shaped tree locally without approving anything", () => {
  const fixture = String.raw`
import os
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

backup_script, verify_script, inventory_script = map(Path, sys.argv[1:])
marker = "synthetic-content-must-not-appear"
config = '{"model":{"provider":"openai-codex"}}'
ephemeral = ("cron/ticker_heartbeat", "gateway_state.json", ".skills_prompt_snapshot.json")
excluded = ("auth.json", "logs/gateway.log", "disk-reserve", "mcp-tokens/tok.json")
durable = ("SOUL.md", "cron/executions.db", "kanban.db", "projects.db")
scaffolds = (
    "audio", "checkpoints", "downloads/connectors", "images", "memories",
    "plugins", "sessions", "skills/local/empty", "tasks", "tools", "workspaces",
)

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    volume = root / "volume"
    state = volume / "state"
    profiles = (state, state / "profiles/homelab")
    for profile in profiles:
        (profile / "cron").mkdir(parents=True)
        for relative in scaffolds:
            (profile / relative).mkdir(parents=True)
        (profile / "config.yaml").write_text(config)
        (profile / "jobs.json").write_text("[]")
        (profile / "cron/jobs.json").write_text("[]")
        for relative in (*ephemeral, *excluded):
            path = profile / relative
            path.parent.mkdir(exist_ok=True)
            path.write_text(marker)
        # Keep the two local fixture sessions in the built-in state database.
        (profile / "SOUL.md").write_text("" if profile == state else marker)
        for relative in ("state.db", *durable[1:]):
            with closing(sqlite3.connect(profile / relative)) as db:
                assert db.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
                db.execute("CREATE TABLE sessions (turn_started_at INTEGER)")
                db.executemany("INSERT INTO sessions VALUES (?)", ((1,), (2,)))
                db.commit()
    (volume / ".hermes-state").write_text("hermes-desktop\n")
    inventory = root / "inventory"
    inventory.write_text("")
    report = root / "private-report"
    target = root / "snapshot"
    backup = [backup_script, "--source", volume, "--output", target, "--inventory", inventory]
    verify = [verify_script, "--restore-dir", target, "--inventory", inventory]
    inspect = [inventory_script, "--state-dir", state]

    def run(command, status=0):
        result = subprocess.run([sys.executable, "-B", *command], text=True, capture_output=True)
        assert result.returncode == status, result
        assert marker not in result.stdout + result.stderr, result
        return result

    unlisted = 'Hermes snapshot failed: Unlisted state paths: "SOUL.md", "cron/executions.db", "kanban.db", "profiles/homelab/SOUL.md", "profiles/homelab/cron/executions.db", "profiles/homelab/kanban.db", "profiles/homelab/projects.db", "projects.db"\n'
    assert run(backup, 1).stderr == unlisted
    assert not target.exists()
    candidates = [f"{profile} {relative}" for profile in ("default", "homelab") for relative in durable]
    expected = ["# 8 unreviewed path candidates; nothing is approved", *["# " + line for line in candidates]]
    soul = state / "SOUL.md"
    soul.chmod(0)
    try:
        assert run(inspect).stdout.splitlines() == expected
    finally:
        soul.chmod(0o600)
    assert run([*inspect, "--output", report]).stdout == ""
    assert stat.S_IMODE(report.stat().st_mode) == 0o600
    assert report.read_text().splitlines() == expected
    assert "Cannot inspect state or write a new private report" in run([*inspect, "--output", report], 1).stderr
    assert "Report must be outside the state directory" in run([*inspect, "--output", state / "report"], 1).stderr
    inventory.write_text(report.read_text())
    assert run(backup, 1).stderr == unlisted
    assert not target.exists()

    for relative in ephemeral:
        inventory.write_text(f"default {relative}\n")
        assert "Inventory lists an excluded path" in run(backup, 1).stderr
    inventory.write_text("\n".join(candidates) + "\n")
    run(backup)
    assert "8 SQLite databases checked" in run(verify).stdout
    assert (target / "SOUL.md").read_bytes() == b""
    for profile in (target, target / "profiles/homelab"):
        for relative in (*scaffolds, *ephemeral, *excluded):
            assert not (profile / relative).exists(), relative
        for relative in ("state.db", *durable[1:]):
            with closing(sqlite3.connect(profile / relative)) as db:
                assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
                assert db.execute("SELECT turn_started_at FROM sessions").fetchall() == [(1,), (2,)]
    (target / "sessions").mkdir()
    assert 'Unlisted state paths: "sessions"' in run(verify, 1).stderr
    shutil.rmtree(target)

    unknown = state / "sessions" / "unexpected.txt"
    unknown.write_text(marker)
    assert 'Unlisted state paths: "sessions/unexpected.txt"' in run(backup, 1).stderr
    assert not target.exists()
    unknown.unlink()
    (state / "sessions" / "alias").symlink_to(state / "SOUL.md")
    (state / "sessions" / "linked").hardlink_to(state / "SOUL.md")
    os.mkfifo(state / "sessions" / "pipe")
    blocked_report = root / "blocked"
    blocked = run([*inspect, "--output", blocked_report], 1)
    assert not blocked_report.exists()
    assert blocked.stdout == ""
    assert 'Expected a regular file at "sessions/alias"' in blocked.stderr
    assert 'Expected a regular file at "sessions/pipe"' in blocked.stderr
    assert 'Hard-linked state file: "sessions/linked"' in blocked.stderr
    assert not target.exists()
`;
  execFileSync(
    "python3",
    [
      "-B",
      "-c",
      fixture,
      path.join(trial, "sqlite-backup-b2.py"),
      path.join(trial, "verify-restore-b2.py"),
      path.join(trial, "inventory-b2.py"),
    ],
    { cwd: root, encoding: "utf-8" }
  );
});
