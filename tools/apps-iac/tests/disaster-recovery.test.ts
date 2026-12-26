import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Providers } from "@alchemy.run/kubernetes";
import { NodeServices } from "@effect/platform-node";
import { assert, expect, layer } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { collection } from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import { Effect, Layer, Schema } from "effect";

import { objectId } from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { applyBatches, apps, renderApps } from "../src/stack.ts";
import { PrewarmedKustomizeCache } from "./kustomize-cache.ts";

const Live = PrewarmedKustomizeCache.pipe(
  Layer.provide(ProcessLive),
  Layer.provideMerge(NodeServices.layer)
);
const options = { includeDeployerTargets: true, includeExtras: true };
const postgres = "postgresql.cnpg.io:Cluster:database:pg-primary";
const claim = ":PersistentVolumeClaim:database:pg-backup";
const backup = "batch:CronJob:database:pg-backup";
const drill = "batch:CronJob:database:pg-restore-drill";
const cleanup = "batch:CronJob:database:pg-backup-cleanup";
const nas = "batch:CronJob:backup:nas-backup";
const nasVerify = "batch:CronJob:backup:nas-backup-verify";
const resource = (objects: readonly KubeObject[], id: string) => {
  const object = objects.find((candidate) => objectId(candidate) === id);
  assert.isDefined(object, id);
  return object;
};
const jobContainer = Schema.decodeUnknownSync(
  Schema.Struct({
    jobTemplate: Schema.Struct({
      spec: Schema.Struct({
        template: Schema.Struct({
          spec: Schema.Struct({
            containers: Schema.Tuple([
              Schema.Struct({
                args: Schema.Tuple([Schema.String]),
                command: Schema.NonEmptyArray(Schema.String),
                env: Schema.optionalKey(
                  Schema.Array(
                    Schema.Struct({
                      name: Schema.String,
                      value: Schema.optionalKey(Schema.String),
                      valueFrom: Schema.optionalKey(Schema.Unknown),
                    })
                  )
                ),
              }),
            ]),
          }),
        }),
      }),
    }),
  })
);
const containerFor = (job: KubeObject) =>
  jobContainer(job.spec).jobTemplate.spec.template.spec.containers[0];

const runJob = (job: KubeObject, directory: string, fixture: string) => {
  const { args, command } = containerFor(job);
  expect(command).toEqual(["/bin/sh", "-eu", "-c"]);
  // Substitute only the mounted volume path and external PostgreSQL commands.
  const script = args[0].replaceAll("/backup/", "./");
  const result = spawnSync(
    command[0],
    [...command.slice(1), `${fixture}\n${script}`],
    {
      cwd: directory,
      encoding: "utf-8",
      env: { PATH: process.env.PATH, RETENTION_DAYS: "14" },
      timeout: 5000,
    }
  );
  expect(result.error).toBeUndefined();
  return result;
};

const fakePg = `
date() { printf '%s\n' 20261230123059; }
sleep() { :; }
pg_dump() {
  [ "$1" = --format=custom ] || return 2
  case "$2" in --file=*) printf '%s\n' "$archive" > "\${2#--file=}" ;; *) return 2 ;; esac
}
pg_restore() { [ "$1" = --list ] && [ "$(cat "$2")" = fixture-archive ]; }
`;

layer(Live, { timeout: "60 seconds" })(
  "cold-start disaster recovery",
  (test) => {
    test.effect(
      "establishes namespaces before stateful resources and retains recovery assets on destroy",
      () =>
        Effect.gen(function* () {
          const [first, ...rest] = applyBatches(yield* renderApps(options));
          assert.isDefined(first);
          expect(first.every(({ kind }) => kind === "Namespace")).toBe(true);
          expect(first.map(({ metadata }) => metadata.name)).toEqual(
            expect.arrayContaining(["database", "backup"])
          );
          const objects = rest.flat();
          expect(objects.some(({ kind }) => kind === "Namespace")).toBe(false);
          const stack = Stack.of({
            actions: {},
            bindings: {},
            name: "homelab-apps",
            resources: {},
            stage: "test",
          });
          yield* apps({ auth: { kind: "kubeconfig" } }, options).pipe(
            RemovalPolicy.destroy(),
            Effect.provideServiceEffect(Providers, collection([])),
            Effect.provideService(Stack, stack)
          );
          for (const id of [
            postgres,
            claim,
            backup,
            drill,
            cleanup,
            nas,
            nasVerify,
          ]) {
            resource(objects, id);
            expect(stack.resources[id]?.RemovalPolicy, id).toBe("retain");
          }
        }),
      60_000
    );

    test.effect(
      "shares the backup claim while giving the manual restore drill read-only access",
      () =>
        Effect.gen(function* () {
          const objects = (yield* renderApps(options)).flat();
          expect(resource(objects, claim).spec).toMatchObject({
            accessModes: ["ReadWriteOnce"],
            storageClassName: "local-path",
          });
          expect(resource(objects, postgres).spec).toMatchObject({
            bootstrap: { initdb: { dataChecksums: true } },
          });
          expect(resource(objects, backup).spec).toMatchObject({
            concurrencyPolicy: "Forbid",
            jobTemplate: { spec: { backoffLimit: 2 } },
          });
          for (const [id, readOnly] of [
            [backup, false],
            [cleanup, false],
            [drill, true],
          ] as const) {
            const job = resource(objects, id);
            if (id !== backup) {
              expect(job.spec).toMatchObject({
                suspend: true,
                jobTemplate: {
                  spec: {
                    activeDeadlineSeconds: expect.any(Number),
                    backoffLimit: 0,
                  },
                },
              });
            }
            expect(job.spec).toMatchObject({
              jobTemplate: {
                spec: {
                  template: {
                    spec: {
                      restartPolicy: "Never",
                      volumes: expect.arrayContaining([
                        {
                          name: "backup",
                          persistentVolumeClaim: {
                            claimName: "pg-backup",
                            ...(readOnly && { readOnly: true }),
                          },
                        },
                      ]),
                      containers: [
                        expect.objectContaining({
                          volumeMounts: expect.arrayContaining([
                            {
                              name: "backup",
                              mountPath: "/backup",
                              ...(readOnly && { readOnly: true }),
                            },
                          ]),
                        }),
                      ],
                    },
                  },
                },
              },
            });
          }
        }),
      60_000
    );

    test.effect(
      "publishes a readable backup for a fresh drill, but not a corrupt dump",
      () =>
        Effect.gen(function* () {
          const objects = (yield* renderApps(options)).flat();
          const backupJob = resource(objects, backup);
          const restoreJob = resource(objects, drill);
          const directory = mkdtempSync(
            path.join(tmpdir(), "alchemy-pg-drill-")
          );
          const dump = "knowledge-20261230123059.dump";
          try {
            writeFileSync(
              path.join(directory, "knowledge-20261231123059.dump.tmp"),
              "fixture-archive"
            );
            const empty = runJob(restoreJob, directory, fakePg);
            expect(empty.status).toBe(1);
            expect(empty.stdout).toContain("No completed backup dump found");
            expect(
              runJob(backupJob, directory, `${fakePg}\narchive=fixture-archive`)
                .status
            ).toBe(0);
            expect(runJob(restoreJob, directory, fakePg)).toMatchObject({
              status: 0,
              stdout: expect.stringContaining(dump),
            });
            expect(readFileSync(path.join(directory, dump), "utf-8")).toBe(
              "fixture-archive\n"
            );
            expect(readdirSync(directory)).not.toContain(`${dump}.tmp`);
            expect(
              runJob(backupJob, directory, `${fakePg}\narchive=corrupt`).status
            ).toBe(1);
            expect(readFileSync(path.join(directory, dump), "utf-8")).toBe(
              "fixture-archive\n"
            );
            writeFileSync(
              path.join(directory, "knowledge-20261231123059.dump"),
              "corrupt"
            );
            const corrupt = runJob(restoreJob, directory, fakePg);
            expect(corrupt.status).toBe(1);
            expect(corrupt.stdout).toBe("");
          } finally {
            rmSync(directory, { force: true, recursive: true });
          }
        }),
      60_000
    );

    test.effect(
      "keeps NAS backup and integrity verification on the same recoverable repository",
      () =>
        Effect.gen(function* () {
          const objects = (yield* renderApps(options)).flat();
          const writer = containerFor(resource(objects, nas));
          const reader = containerFor(resource(objects, nasVerify));
          expect(writer.args[0]).toMatch(
            /set -eu[\s\S]*restic backup \/nas[\s\S]*restic forget/u
          );
          expect(reader.args[0]).toMatch(
            /set -eu\s+restic check --read-data-subset=\S+[^\n]*\nrestic prune/u
          );
          for (const [name, source] of [
            [
              "RESTIC_REPOSITORY",
              { value: expect.stringMatching(/^b2:[^\s]+$/u) },
            ],
            ["RESTIC_PASSWORD_FILE", { value: "/etc/restic/password" }],
            [
              "B2_ACCOUNT_ID",
              {
                valueFrom: {
                  secretKeyRef: { name: "nas-backup-b2", key: "keyID" },
                },
              },
            ],
            [
              "B2_ACCOUNT_KEY",
              {
                valueFrom: {
                  secretKeyRef: { name: "nas-backup-b2", key: "appKey" },
                },
              },
            ],
          ] as const) {
            expect(writer.env).toContainEqual({ name, ...source });
            expect(
              reader.env?.find((env) => env.name === name),
              name
            ).toEqual(writer.env?.find((env) => env.name === name));
          }
          for (const id of [nas, nasVerify]) {
            expect(resource(objects, id).spec).toMatchObject({
              concurrencyPolicy: "Forbid",
              jobTemplate: {
                spec: {
                  backoffLimit: 2,
                  template: {
                    spec: {
                      volumes: expect.arrayContaining([
                        {
                          name: "restic-password",
                          secret: {
                            secretName: "nas-backup-restic",
                            items: [{ key: "password", path: "password" }],
                          },
                        },
                      ]),
                    },
                  },
                },
              },
            });
          }
        }),
      60_000
    );
  }
);
