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
const JobSpec = Schema.Struct({
  jobTemplate: Schema.Struct({
    spec: Schema.Struct({
      template: Schema.Struct({
        spec: Schema.Struct({
          containers: Schema.Array(
            Schema.Struct({
              args: Schema.Tuple([Schema.String]),
              command: Schema.Array(Schema.String),
              securityContext: Schema.Unknown,
              volumeMounts: Schema.Unknown,
            })
          ),
          securityContext: Schema.Unknown,
          volumes: Schema.Unknown,
        }),
      }),
    }),
  }),
});

const jobs = ["pg-backup", "pg-backup-cleanup", "pg-restore-drill"] as const;
type JobName = (typeof jobs)[number];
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
  const [container] = spec.containers;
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
[ "$1" = --list ]
[ -s "$2" ]
[ "\${FAIL_RESTORE:-}" != yes ]`
  );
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
    [...options, container.args[0].replaceAll("/backup", "./backup")],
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

it("checks and hashes the latest completed dump by timestamp, ignoring temporary files and symlinks", () => {
  const older = "knowledge-20260301000000.dump";
  dump(older);
  dump(filename, 2);
  dump("knowledge-20260501000000.dump.tmp");
  dump("knowledge-invalid.dump");
  symlinkSync(
    older,
    path.join(scratch, "backup", "knowledge-20260901000000.dump")
  );
  const result = run("pg-restore-drill");
  expect(result.status, result.stderr).toBe(0);
  expect(calls()).toBe(`pg_restore --list ./backup/${filename}`);
  expect(result.stdout).toMatch(/^[a-f0-9]{64} {2}/u);
  expect(result.stdout).toContain(`./backup/${filename}`);
});

it("fails the scheduled restore check when no completed dump exists", () => {
  dump(`${filename}.tmp`);
  const result = run("pg-restore-drill");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("No completed backup dump found");
  expect(calls()).toBe("");
});

it("fails the scheduled restore check if pg_restore rejects the archive", () => {
  dump(filename);
  const result = run("pg-restore-drill", { FAIL_RESTORE: "yes" });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(calls()).toBe(`pg_restore --list ./backup/${filename}`);
  expect(files()).toEqual([filename]);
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
  const result = run("pg-backup-cleanup", { RETENTION_DAYS: "2" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("Pruned 1 old completed dump(s)\n");
  expect(files()).toEqual([`${oldest}.tmp`, recent, retained, filename]);
});

it("does nothing when cleanup finds no backups", () => {
  const result = run("pg-backup-cleanup");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("Pruned 0 old completed dump(s)\n");
  expect(files()).toEqual([]);
});
