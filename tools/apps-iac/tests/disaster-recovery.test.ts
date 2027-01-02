import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Providers } from "@alchemy.run/kubernetes";
import { assert, expect, it, layer } from "@effect/vitest";
import { collection } from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import { Effect, Schema } from "effect";

import { objectId } from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { applyBatches, apps, renderApps } from "../src/stack.ts";
import {
  RenderFixtures,
  renderOptions as renderFixtureOptions,
} from "./kustomize-cache.ts";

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
const scriptContainer = Schema.Struct({
  name: Schema.String,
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
});
const podSpec = Schema.decodeUnknownSync(
  Schema.Struct({
    jobTemplate: Schema.Struct({
      spec: Schema.Struct({
        template: Schema.Struct({
          spec: Schema.Struct({
            containers: Schema.Array(scriptContainer),
            initContainers: Schema.optionalKey(Schema.Array(scriptContainer)),
            volumes: Schema.Array(Schema.Unknown),
          }),
        }),
      }),
    }),
  })
);
const podFor = (job: KubeObject) =>
  podSpec(job.spec).jobTemplate.spec.template.spec;
const containerFor = (job: KubeObject, name: string) => {
  const { containers, initContainers = [] } = podFor(job);
  const container = [...initContainers, ...containers].find(
    (item) => item.name === name
  );
  assert.isDefined(container, name);
  return container;
};

const runContainer = (
  job: KubeObject,
  name: string,
  directory: string,
  fixture: string
) => {
  const { args, command } = containerFor(job, name);
  expect(command).toEqual(["/bin/sh", "-eu", "-c"]);
  const script = args[0]
    .replaceAll("/backup/", "./backup/")
    .replaceAll("/tmp/", "./tmp/");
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
pg_restore() {
  case "$*" in
    "--list "*) [ "$(cat "$2")" = fixture-archive ] ;;
    "--exit-on-error --no-owner --no-privileges --dbname=knowledge_restore "*)
      [ -f ./tmp/database ] && [ "$(cat "$5")" = fixture-archive ] &&
        cp "$5" ./tmp/restored ;;
    *) return 2 ;;
  esac
}
initdb() { mkdir "\${1#--pgdata=}"; }
pg_ctl() { :; }
createdb() { [ "$1" = knowledge_restore ] && touch ./tmp/database; }
psql() {
  [ "$*" = "--no-psqlrc --dbname=knowledge_restore --set=ON_ERROR_STOP=1 --command=SELECT count(*) FROM public.document_version; SELECT count(*) FROM public.ingest_job;" ] &&
    [ "$(cat ./tmp/restored)" = fixture-archive ]
}
`;

const fakeRestic = `
repository=../repository
restic() {
  case "$*" in
    'cat config') [ -d "$repository" ] ;;
    init) mkdir "$repository" ;;
    '--retry-lock=15m backup --host pg-primary --stdin --stdin-filename knowledge.dump')
      cat > "$repository/knowledge.dump" ;;
    '--retry-lock=15m forget --keep-daily 30 --keep-weekly 8 --prune')
      [ -s "$repository/knowledge.dump" ] ;;
    '--retry-lock=15m restore latest --host pg-primary --verify --target '*)
      [ -s "$repository/knowledge.dump" ] || return 1
      mkdir -p "$8"
      cp "$repository/knowledge.dump" "$8/knowledge.dump" ;;
    *) return 2 ;;
  esac
}
`;

it.each([
  ["deploy/nas-backup/README.md", "First-time NAS repository seed"],
  [
    "docs/runbook-nas-backup-recovery.md",
    "Initialize only a known-empty NAS repository",
  ],
])("documents the first NAS seed prerequisite in %s", (file, heading) => {
  const markdown = readFileSync(
    new URL(`../../../${file}`, import.meta.url),
    "utf-8"
  );
  const section = markdown.split(`## ${heading}\n`)[1]?.split("\n## ")[0];
  expect(section).toContain("NAS backup failed (restic exit 10)");
  expect(section).toContain(
    "Restic exit 10 is not proof that the repository is empty."
  );
  expect(section).toContain(
    "Separate operator approval is required for the one-time `restic init` before the first backup Job."
  );
  expect(section).toContain(
    "Verify in B2 that the exact `restic-nas/` prefix in `gwkline-homelab-nas` contains zero objects. Stop if you find any object, the listing is incomplete, or access fails."
  );
  expect(section).toContain(
    "The NAS backup Job targets `b2:gwkline-homelab-nas:/restic-nas`. Its credential references are `backblaze-b2/key_id`, `backblaze-b2/secret_key`, and `restic-nas/password`."
  );
});

layer(RenderFixtures, renderFixtureOptions)(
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
      "keeps a local backup claim but runs the scheduled restore drill from offsite",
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
          for (const id of [backup, cleanup]) {
            const job = resource(objects, id);
            if (id === cleanup) {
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
                          },
                        },
                      ]),
                      [id === backup ? "initContainers" : "containers"]: [
                        expect.objectContaining({
                          volumeMounts: expect.arrayContaining([
                            {
                              name: "backup",
                              mountPath: "/backup",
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
          const backupJob = resource(objects, backup);
          expect(backupJob.spec).toMatchObject({
            jobTemplate: {
              spec: {
                template: {
                  spec: {
                    containers: [
                      expect.objectContaining({
                        name: "upload",
                        volumeMounts: expect.arrayContaining([
                          {
                            name: "backup",
                            mountPath: "/backup",
                            readOnly: true,
                          },
                        ]),
                      }),
                    ],
                  },
                },
              },
            },
          });
          const restoreJob = resource(objects, drill);
          expect(restoreJob.spec).toMatchObject({
            concurrencyPolicy: "Forbid",
            schedule: "0 5 * * *",
            jobTemplate: {
              spec: {
                activeDeadlineSeconds: expect.any(Number),
                backoffLimit: 0,
                template: { spec: { restartPolicy: "Never" } },
              },
            },
          });
          expect(restoreJob.spec).not.toMatchObject({ suspend: true });
          const restorePod = podFor(restoreJob);
          expect(restorePod.volumes).not.toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                persistentVolumeClaim: expect.anything(),
              }),
            ])
          );
          expect(restorePod.initContainers?.map(({ name }) => name)).toEqual([
            "download",
          ]);
          expect(restorePod.containers.map(({ name }) => name)).toEqual([
            "restore-dump",
          ]);
          expect(containerFor(restoreJob, "restore-dump").env).toBeUndefined();
          const repository = (job: KubeObject, name: string) =>
            containerFor(job, name).env?.find(
              (item) => item.name === "RESTIC_REPOSITORY"
            );
          expect(repository(backupJob, "upload")?.value).toMatch(
            /^b2:[^\s]+$/u
          );
          expect(repository(restoreJob, "download")).toEqual(
            repository(backupJob, "upload")
          );
        }),
      60_000
    );

    test.effect(
      "restores an offsite backup into fresh scratch storage without the source claim",
      () =>
        Effect.gen(function* () {
          const objects = (yield* renderApps(options)).flat();
          const backupJob = resource(objects, backup);
          const restoreJob = resource(objects, drill);
          const directory = mkdtempSync(
            path.join(tmpdir(), "alchemy-pg-drill-")
          );
          const dump = "knowledge-20261230123059.dump";
          const writer = path.join(directory, "writer");
          const reader = path.join(directory, "reader");
          const claimDir = path.join(writer, "backup");
          const repository = path.join(directory, "repository");
          const snapshot = path.join(repository, "knowledge.dump");
          try {
            mkdirSync(claimDir, { recursive: true });
            mkdirSync(path.join(writer, "tmp"));
            mkdirSync(path.join(reader, "tmp"), { recursive: true });
            writeFileSync(
              path.join(claimDir, "knowledge-20261231123059.dump.tmp"),
              "fixture-archive"
            );
            expect(
              runContainer(restoreJob, "download", reader, fakeRestic).status
            ).toBe(1);
            const empty = runContainer(
              restoreJob,
              "restore-dump",
              reader,
              fakePg
            );
            expect(empty.status).toBe(1);
            expect(empty.stdout).toContain(
              "No completed offsite backup dump found"
            );
            expect(
              runContainer(
                backupJob,
                "pg-backup",
                writer,
                `${fakePg}\narchive=fixture-archive`
              ).status
            ).toBe(0);
            expect(readFileSync(path.join(claimDir, dump), "utf-8")).toBe(
              "fixture-archive\n"
            );
            expect(readdirSync(claimDir)).not.toContain(`${dump}.tmp`);
            expect(
              runContainer(backupJob, "upload", writer, fakeRestic).status
            ).toBe(0);
            expect(
              runContainer(
                backupJob,
                "pg-backup",
                writer,
                `${fakePg}\narchive=corrupt`
              ).status
            ).toBe(1);
            expect(readFileSync(path.join(claimDir, dump), "utf-8")).toBe(
              "fixture-archive\n"
            );
            rmSync(writer, { recursive: true });
            expect(readFileSync(snapshot, "utf-8")).toBe("fixture-archive\n");
            expect(
              runContainer(restoreJob, "download", reader, fakeRestic).status
            ).toBe(0);
            expect(
              runContainer(restoreJob, "restore-dump", reader, fakePg)
            ).toMatchObject({
              status: 0,
              stdout: expect.stringContaining(
                "Scratch database restore succeeded"
              ),
            });
            expect(
              readFileSync(path.join(reader, "tmp/restored"), "utf-8")
            ).toBe("fixture-archive\n");
            rmSync(path.join(reader, "tmp"), { recursive: true });
            mkdirSync(path.join(reader, "tmp"));
            writeFileSync(snapshot, "corrupt");
            expect(
              runContainer(restoreJob, "download", reader, fakeRestic).status
            ).toBe(0);
            const corrupt = runContainer(
              restoreJob,
              "restore-dump",
              reader,
              fakePg
            );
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
          const writer = containerFor(resource(objects, nas), "restic");
          const verifyJob = resource(objects, nasVerify);
          const reader = containerFor(verifyJob, "restic");
          expect(writer.args[0]).toMatch(
            /set -eu[\s\S]*restic backup \/nas[\s\S]*restic forget/u
          );
          expect(reader.args[0]).toMatch(
            /set -eu\s+restic --retry-lock=30m check --read-data-subset=\S+[^\n]*\nrestic --retry-lock=30m prune/u
          );
          expect(podFor(verifyJob).volumes).not.toEqual(
            expect.arrayContaining([
              expect.objectContaining({ hostPath: expect.anything() }),
            ])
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

    test.effect(
      "fails the NAS Job without retrying its saved snapshot after a retention lock",
      () =>
        Effect.gen(function* () {
          const objects = (yield* renderApps(options)).flat();
          const job = resource(objects, nas);
          const { args, command } = containerFor(job, "restic");
          expect(command).toEqual(["/bin/sh", "-c"]);
          expect(args[0]).not.toMatch(/\brestic\s+init\b/u);
          expect(job.spec).toMatchObject({
            jobTemplate: {
              spec: {
                backoffLimit: 2,
                podFailurePolicy: {
                  rules: [
                    {
                      action: "FailJob",
                      onExitCodes: {
                        containerName: "restic",
                        operator: "In",
                        values: [42],
                      },
                    },
                  ],
                },
                template: { spec: { restartPolicy: "Never" } },
              },
            },
          });
          const run = (backupExit: number, forgetExit: number) => {
            const result = spawnSync(
              command[0],
              [
                ...command.slice(1),
                `
restic() {
  printf '%s\\n' "$*" >&2
  case "$1" in
    backup) return "$BACKUP_EXIT" ;;
    forget)
      if [ "$FORGET_EXIT" -ne 0 ]; then echo "repository is already locked" >&2; fi
      return "$FORGET_EXIT" ;;
    *) exit 99 ;;
  esac
}
${args[0]}`,
              ],
              {
                encoding: "utf-8",
                env: {
                  BACKUP_EXIT: String(backupExit),
                  FORGET_EXIT: String(forgetExit),
                },
                timeout: 5000,
              }
            );
            expect(result.error).toBeUndefined();
            return result;
          };
          const upload =
            "backup /nas --exclude /nas/lost+found --limit-upload 4000 --verbose=1";
          const forget = "forget --keep-within 90d --verbose=1";
          const success = run(0, 0);
          expect(success.status).toBe(0);
          expect(success.stdout.trim()).toBe("NAS snapshot saved");
          expect(success.stderr.trim().split("\n")).toEqual([upload, forget]);
          const locked = run(0, 11);
          expect(locked.status).toBe(42);
          expect(locked.stdout.trim()).toBe("NAS snapshot saved");
          expect(locked.stderr.trim().split("\n")).toEqual([
            upload,
            forget,
            "repository is already locked",
            "NAS snapshot saved, but retention failed (restic exit 11)",
          ]);
          for (const status of [10, 42]) {
            const failed = run(status, 0);
            expect(failed.status).toBe(1);
            expect(failed.stdout).toBe("");
            expect(failed.stderr.trim().split("\n")).toEqual([
              upload,
              `NAS backup failed (restic exit ${status})`,
            ]);
          }
        }),
      60_000
    );
  }
);
