import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { assert, expect, it } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Schema } from "effect";
import { afterEach, beforeAll, beforeEach } from "vitest";

import { renderModule } from "../src/modules.ts";
import type { KubeObject } from "../src/objects.ts";
import { postgresModule } from "../src/postgres.ts";

const containerSecurity = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  readOnlyRootFilesystem: true,
};
const JobContainers = Schema.Array(
  Schema.Struct({
    args: Schema.Tuple([Schema.String]),
    command: Schema.Array(Schema.String),
    name: Schema.String,
    securityContext: Schema.Unknown,
    volumeMounts: Schema.Unknown,
  })
);
const JobSpec = Schema.Struct({
  jobTemplate: Schema.Struct({
    spec: Schema.Struct({
      template: Schema.Struct({
        spec: Schema.Struct({
          containers: JobContainers,
          initContainers: Schema.optional(JobContainers),
          securityContext: Schema.Unknown,
          volumes: Schema.Unknown,
        }),
      }),
    }),
  }),
});

const jobs = ["pg-backup", "pg-backup-cleanup", "pg-restore-drill"] as const;
type JobName = (typeof jobs)[number];
const containerNames = {
  "pg-backup": "pg-backup",
  "pg-backup-cleanup": "prune-old-dumps",
  "pg-restore-drill": "restore-dump",
} satisfies Record<JobName, string>;
let objects: readonly KubeObject[];
let scratch: string;

const resource = (kind: string, name: string) => {
  const object = objects.find(
    (entry) =>
      entry.kind === kind &&
      entry.metadata.name === name &&
      entry.metadata.namespace === "database"
  );
  assert.isDefined(object, `missing ${kind}/database/${name}`);
  return object;
};

const job = (name: JobName) => {
  const { jobTemplate } = Schema.decodeUnknownSync(JobSpec)(
    resource("CronJob", name)["spec"]
  );
  const { spec } = jobTemplate.spec.template;
  const container = [...spec.containers, ...(spec.initContainers ?? [])].find(
    (entry) => entry.name === containerNames[name]
  );
  assert.isDefined(container);
  return { container, spec };
};

beforeAll(
  () =>
    Effect.runPromise(
      renderModule(postgresModule).pipe(
        Effect.provide(Layer.provideMerge(ProcessLive, NodeServices.layer)),
        Effect.tap((rendered) =>
          Effect.sync(() => {
            ({ objects } = rendered);
          })
        )
      )
    ),
  60_000
);

const stamp = "20260401020304";
const filename = `knowledge-${stamp}.dump`;
const writeStub = (name: string, script: string) =>
  writeFileSync(path.join(scratch, name), `#!/bin/sh\nset -eu\n${script}\n`, {
    mode: 0o700,
  });

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "alchemy-pg-"));
  mkdirSync(path.join(scratch, "backup"));
  mkdirSync(path.join(scratch, "tmp", "offsite"), { recursive: true });
  writeFileSync(path.join(scratch, "calls"), "");
  writeStub("date", `echo ${stamp}`);
  writeStub("sleep", 'echo "sleep $*" >> calls');
  writeStub(
    "pg_dump",
    `
echo "pg_dump $*" >> calls
out=\${2#--file=}
if [ "\${FAIL_FIRST_DUMP:-}" = yes ] && [ ! -f attempted ]; then
  : > attempted
  echo partial > "$out"
  exit 1
fi
[ ! -e "$out" ]
echo archive > "$out"`
  );
  writeStub(
    "pg_restore",
    `
echo "pg_restore $*" >> calls
[ "\${FAIL_RESTORE:-}" != yes ]
case "$1" in
  --list) [ -s "$2" ] ;;
  --exit-on-error) [ -s "$5" ] ;;
  *) exit 2 ;;
esac`
  );
  writeStub("initdb", 'mkdir "${1#--pgdata=}"');
  writeStub("pg_ctl", ":");
  writeStub("createdb", '[ "$1" = knowledge_restore ]');
  writeStub("psql", ":");
});

afterEach(() => {
  rmSync(scratch, { force: true, recursive: true });
});

const run = (name: JobName, env: Record<string, string> = {}) => {
  const { container } = job(name);
  const [shell, ...options] = container.command;
  assert.isDefined(shell);
  return spawnSync(
    shell,
    [
      ...options,
      container.args[0]
        .replaceAll("/backup/", "./backup/")
        .replaceAll("/tmp/", "./tmp/"),
    ],
    {
      cwd: scratch,
      encoding: "utf-8",
      env: { PATH: `${scratch}:/usr/bin:/bin`, RETENTION_DAYS: "14", ...env },
      timeout: 5000,
    }
  );
};
const files = () => readdirSync(path.join(scratch, "backup")).toSorted();
const calls = () =>
  readFileSync(path.join(scratch, "calls"), "utf-8").trimEnd();
const dump = (name: string, daysOld = 0) => {
  const file = path.join(scratch, "backup", name);
  const mtime = Date.now() / 1000 - daysOld * 86_400;
  writeFileSync(file, "archive\n");
  utimesSync(file, mtime, mtime);
};

it("renders the Postgres cluster, backup claim and constrained maintenance jobs", () => {
  expect(resource("Cluster", "pg-primary").apiVersion).toBe(
    "postgresql.cnpg.io/v1"
  );
  expect(resource("PersistentVolumeClaim", "pg-backup").apiVersion).toBe("v1");
  for (const name of jobs) {
    const { container, spec } = job(name);
    expect(spec.securityContext).toMatchObject({ runAsNonRoot: true });
    expect(container.securityContext).toMatchObject(containerSecurity);
    expect(container.command).toEqual(["/bin/sh", "-eu", "-c"]);
    if (name === "pg-restore-drill") {
      expect(container.volumeMounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "tmp", mountPath: "/tmp" }),
        ])
      );
      expect(spec.volumes).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "backup" })])
      );
      continue;
    }
    expect(container.volumeMounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "backup", mountPath: "/backup" }),
      ])
    );
    expect(spec.volumes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "backup",
          persistentVolumeClaim: expect.objectContaining({
            claimName: "pg-backup",
          }),
        }),
      ])
    );
  }
});

it("retries after a partial pg_dump, validates the result and publishes only the completed dump", () => {
  const result = run("pg-backup", { FAIL_FIRST_DUMP: "yes" });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("pg_dump attempt 1 failed");
  expect(result.stdout).toContain(`backup ok ./backup/${filename} sha256:`);
  expect(files()).toEqual([filename]);
  expect(readFileSync(path.join(scratch, "backup", filename), "utf-8")).toBe(
    "archive\n"
  );
  expect(calls().split("\n")).toEqual([
    `pg_dump --format=custom --file=./backup/${filename}.tmp`,
    "sleep 20",
    `pg_dump --format=custom --file=./backup/${filename}.tmp`,
    `pg_restore --list ./backup/${filename}.tmp`,
  ]);
});

it("fails a corrupt backup without leaving a temporary or published dump", () => {
  const result = run("pg-backup", { FAIL_RESTORE: "yes" });
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain("backup ok");
  expect(calls()).toContain(`pg_restore --list ./backup/${filename}.tmp`);
  expect(files()).toEqual([]);
});

const offsiteDump = () =>
  path.join(scratch, "tmp", "offsite", "knowledge.dump");

it("fails the scheduled restore check when the downloaded dump is stale", () => {
  writeFileSync(offsiteDump(), "archive\n");
  const stale = Date.now() / 1000 - 2 * 86_400;
  utimesSync(offsiteDump(), stale, stale);
  const result = run("pg-restore-drill");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("Latest backup is over 36 hours old");
  expect(calls()).toBe("");
});

it("fails the scheduled restore check when no completed dump exists", () => {
  dump(`${filename}.tmp`);
  const result = run("pg-restore-drill");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("No completed offsite backup dump found");
  expect(calls()).toBe("");
});

it("fails the scheduled restore check if pg_restore rejects the archive", () => {
  writeFileSync(offsiteDump(), "archive\n");
  const result = run("pg-restore-drill", { FAIL_RESTORE: "yes" });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(calls()).toBe(
    "pg_restore --exit-on-error --no-owner --no-privileges --dbname=knowledge_restore ./tmp/offsite/knowledge.dump"
  );
  expect(files()).toEqual([]);
});

it("prunes expired dumps but keeps recent ones and at least the newest configured count", () => {
  const oldest = "knowledge-20260301000000.dump";
  const recent = "knowledge-20260302000000.dump";
  const retained = "knowledge-20260303000000.dump";
  dump(oldest, 40);
  dump(recent, 1);
  dump(retained, 30);
  dump(filename);
  dump(`${oldest}.tmp`, 40);
  dump("knowledge-invalid.dump", 40);
  const symlink = "knowledge-20260305000000.dump";
  symlinkSync(oldest, path.join(scratch, "backup", symlink));
  const result = run("pg-backup-cleanup", { RETENTION_DAYS: "2" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("Pruned 1 old completed dump(s)\n");
  expect(files()).toEqual([
    `${oldest}.tmp`,
    recent,
    retained,
    symlink,
    filename,
    "knowledge-invalid.dump",
  ]);
});

it("does nothing when cleanup finds no backups", () => {
  const result = run("pg-backup-cleanup");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("Pruned 0 old completed dump(s)\n");
  expect(files()).toEqual([]);
});
