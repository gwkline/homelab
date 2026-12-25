import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Effect, Layer, Schema } from "effect";
import { expect } from "vitest";

import { verifyBackup } from "../src/backup-verify.ts";
import { restoreScript } from "../src/restore-job.ts";

const ok = (stdout = ""): CommandResult => ({
  command: "kubectl",
  exitCode: 0,
  stderr: "",
  stdout,
});

const backup = () => [
  ok(),
  ok(),
  ok("True"),
  ok("backup ok\n"),
  ok("pg-image:18"),
];
const createRestore = () => [ok(), ok(), ok(), ok()];
const completeRestore = () => [ok("True"), ok("restore done\n")];

const run = Effect.fnUntraced(function* run(
  results: readonly CommandResult[],
  env: Record<string, string> = {}
) {
  const script = makeProcessScript();
  script.results.push(...results);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exit = yield* Effect.exit(
    verifyBackup(env, {
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: (text) => {
        stdout.push(text);
      },
    }).pipe(
      Effect.provide(Layer.merge(makeProcessFake(script), NodeServices.layer))
    )
  );
  expect(script.results).toEqual([]);
  return {
    calls: script.calls,
    exit,
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
});

it.live.each([
  "knowledge",
  "postgres",
  "template0",
  "scratch;drop",
  "x".repeat(64),
])("refuses unsafe restore target %s before contacting Kubernetes", (scratch) =>
  Effect.gen(function* refuseUnsafeTarget() {
    const result = yield* run([], { RESTORE_DB: scratch });
    expect(result.exit._tag).toBe("Failure");
    expect(result.calls).toEqual([]);
    expect(result.stdout).toBe("");
  })
);

it.live(
  "does not drop an existing scratch database when CREATE is refused",
  () =>
    Effect.gen(function* refuseExistingDatabase() {
      const result = yield* run([
        ...backup(),
        { ...ok(), exitCode: 1, stderr: "ERROR: database already exists\n" },
      ]);
      expect(result.exit._tag).toBe("Failure");
      expect(result.stderr).toContain("database already exists");
      expect(result.calls.at(-1)?.args.at(-1)).toBe(
        'CREATE DATABASE "knowledge_restore_test" OWNER knowledge_owner;'
      );
      expect(
        result.calls.some(({ args }) =>
          args.some((arg) => arg.startsWith("DROP DATABASE"))
        )
      ).toBe(false);
    })
);

it.live(
  "uses the completed Job's named PostgreSQL container image and cleans up on success",
  () =>
    Effect.gen(function* checkSuccessfulRestore() {
      const result = yield* run(
        [
          ...backup(),
          ...createRestore(),
          ...completeRestore(),
          ok("public.docs\n"),
          ok("public.docs\n"),
          ok("public.docs|2\n"),
          ok("public.docs|2\n"),
          ok(),
          ok(),
        ],
        {
          PG_CLUSTER: "test-pg",
          PG_DATABASE: "source",
          PG_NS: "test-db",
          RESTORE_DB: "scratch",
        }
      );
      expect(result.exit._tag).toBe("Success");
      expect(result.stdout).toBe(
        "--- backup job log ---\nbackup ok\n--- restore job log ---\nrestore done\n--- source row counts ---\npublic.docs|2\nPASS: backup run + restore test into scratch succeeded\n"
      );
      expect(result.calls[4]?.args.slice(-5)).toEqual([
        "get",
        "job",
        expect.stringMatching(/^pg-backup-verify-\d+$/u),
        "-o",
        'jsonpath={.spec.template.spec.initContainers[?(@.name=="pg-backup")].image}{.spec.template.spec.containers[?(@.name=="pg-backup")].image}',
      ]);
      const job = result.calls.find(({ stdin }) => stdin !== undefined);
      expect(job?.args.slice(-3)).toEqual(["create", "-f", "-"]);
      const manifest = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(job?.stdin ?? "null");
      expect(manifest).toMatchObject({
        metadata: { namespace: "test-db" },
        spec: {
          template: {
            spec: {
              containers: [
                {
                  args: [restoreScript, "pg-restore", "/backup"],
                  command: ["/bin/sh", "-eu", "-c"],
                  env: expect.arrayContaining([
                    { name: "PGHOST", value: "test-pg-rw.test-db.svc" },
                    {
                      name: "PGUSER",
                      valueFrom: {
                        secretKeyRef: {
                          key: "username",
                          name: "test-pg-knowledge-owner",
                        },
                      },
                    },
                    { name: "PGSSLMODE", value: "verify-full" },
                    { name: "TARGET_DB", value: "scratch" },
                  ]),
                  image: "pg-image:18",
                },
              ],
            },
          },
        },
      });
      expect(
        result.calls.some(
          ({ args }) => args.includes("source") && args.includes("test-pg-1")
        )
      ).toBe(true);
      expect(result.calls.at(-2)?.args.slice(-4)).toEqual([
        "delete",
        "job",
        expect.stringMatching(/^pg-restore-verify-\d+$/u),
        "--ignore-not-found",
      ]);
      expect(result.calls.at(-1)?.args.at(-1)).toBe(
        'DROP DATABASE IF EXISTS "scratch" WITH (FORCE);'
      );
    })
);

it.live(
  "cleans up the restore Job and database after a restore Job failure",
  () =>
    Effect.gen(function* checkFailedRestore() {
      const result = yield* run([
        ...backup(),
        ...createRestore(),
        ok(),
        ok("True"),
        ok("restore log\n"),
        ok(),
        ok(),
      ]);
      expect(result.exit._tag).toBe("Failure");
      expect(result.stdout).toContain("restore log\n");
      expect(result.stdout).not.toContain("PASS");
      expect(result.calls.at(-2)?.args).toContain("delete");
      expect(result.calls.at(-1)?.args.at(-1)).toBe(
        'DROP DATABASE IF EXISTS "knowledge_restore_test" WITH (FORCE);'
      );
    })
);

it.live(
  "drops only the database if extension setup fails before Job creation",
  () =>
    Effect.gen(function* checkFailedExtensionSetup() {
      const result = yield* run([
        ...backup(),
        ok(),
        { ...ok(), exitCode: 1 },
        ok(),
      ]);
      expect(result.exit._tag).toBe("Failure");
      expect(result.calls.some(({ stdin }) => stdin !== undefined)).toBe(false);
      expect(result.calls.at(-1)?.args.at(-1)).toBe(
        'DROP DATABASE IF EXISTS "knowledge_restore_test" WITH (FORCE);'
      );
    })
);

it.live.each([
  ["tables", "public.other\n", "public.docs|2\n", "> public.other\n"],
  ["counts", "public.docs\n", "public.docs|3\n", "> public.docs|3\n"],
])(
  "reports a %s mismatch and still cleans up",
  ([_label, restoredTables, restoredCounts, diff]) =>
    Effect.gen(function* checkMismatch() {
      const result = yield* run([
        ...backup(),
        ...createRestore(),
        ...completeRestore(),
        ok("public.docs\n"),
        ok(restoredTables),
        ok("public.docs|2\n"),
        ok(restoredCounts),
        ok(),
        ok(),
      ]);
      expect(result.exit._tag).toBe("Failure");
      expect(result.stdout).toContain(diff);
      expect(result.stdout).not.toContain("PASS");
      expect(result.calls.at(-2)?.args).toContain("delete");
      expect(result.calls.at(-1)?.args.at(-1)).toBe(
        'DROP DATABASE IF EXISTS "knowledge_restore_test" WITH (FORCE);'
      );
    })
);
