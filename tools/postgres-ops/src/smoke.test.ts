import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import {
  makeProcessFake,
  makeProcessScript,
  ProcessDown,
} from "@homelab/process/fake";
import { Console, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { runSmoke } from "./run.ts";

const healthy = "Cluster in healthy state";
const starting = "Setting up primary";
const password = "fixture-only password: \\ &'☃";
const encoded = Buffer.from(password).toString("base64");

const result = (stdout: string, exitCode = 0, stderr = ""): CommandResult => ({
  command: "kubectl",
  exitCode,
  stderr,
  stdout,
});

const fixture = (
  args: readonly string[],
  outputs: readonly (string | CommandResult)[] = [],
  env: NodeJS.ProcessEnv = {}
) => {
  const script = makeProcessScript();
  script.results.push(
    ...outputs.map((output) =>
      typeof output === "string" ? result(output) : output
    )
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  const program = Effect.gen(function* runFixture() {
    const console = yield* Console.Console;
    return yield* runSmoke(args, env).pipe(
      Effect.provide(
        outputs.length === 0 ? ProcessDown : makeProcessFake(script)
      ),
      Effect.provideService(Console.Console, {
        ...console,
        error: (line: string) => stderr.push(line),
        log: (line: string) => stdout.push(line),
      })
    );
  });
  return { program, script, stderr, stdout };
};

const databaseResults = [
  "2\n",
  "pg_stat_statements,pg_textsearch\n",
  "2\n",
  "1\n",
  "3\n",
];
const databasePasses = [
  "PASS: both extensions installed (vector, pg_textsearch)",
  "PASS: shared_preload_libraries = pg_stat_statements,pg_textsearch",
  "PASS: both smoke indexes present (hnsw, bm25)",
  "PASS: vector similarity ranks the postgres doc first",
  "PASS: BM25 ranked query via to_bm25query hits the search doc",
];
const getCluster = [
  "get",
  "cluster",
  "-n",
  "database",
  "pg-primary",
  "-o",
  "jsonpath={.status.phase}",
];
const getSecret = [
  "get",
  "secret",
  "-n",
  "database",
  "pg-primary-knowledge-owner",
  "-o",
  "jsonpath={.data.password}",
];
const verifyResults = [healthy, encoded, "4\n", ...databaseResults];

it.effect("rejects missing, unknown, and extra arguments with exit 2", () =>
  Effect.gen(function* checkUsage() {
    for (const args of [[], ["bogus"], ["seed", "verify"]]) {
      const step = fixture(args, [healthy]);
      assert.equal(yield* step.program, 2);
      assert.deepEqual(step.stderr, [
        "usage: tools/postgres-ops/src/smoke.ts seed|restart|verify",
      ]);
      assert.isEmpty(step.stdout);
      assert.isEmpty(step.script.calls);
    }
  })
);

it.effect("seeds the schema and checks the ranked queries", () =>
  Effect.gen(function* checkSeed() {
    const step = fixture(
      ["seed"],
      [healthy, encoded, "INSERT 0 4\n", ...databaseResults]
    );
    assert.equal(yield* step.program, 0);
    assert.deepEqual(step.stdout, [
      "INSERT 0 4",
      ...databasePasses,
      "seeded 4 rows in database/knowledge (schema smoke)",
    ]);
    assert.isEmpty(step.stderr);
    const [cluster, secret, seed, extensions, preload, indexes, vector, bm25] =
      step.script.calls;
    assert.deepEqual(cluster?.args, getCluster);
    assert.deepEqual(secret?.args, getSecret);
    const psqlArgs = [
      "exec",
      "-i",
      "-n",
      "database",
      "pg-primary-1",
      "--",
      "sh",
      "-c",
      'IFS= read -r PGPASSWORD && export PGPASSWORD && exec psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 "$@"',
      "psql",
      "-U",
      "knowledge_owner",
      "-d",
      "knowledge",
    ];
    assert.deepEqual(seed?.args, psqlArgs);
    assert.include(seed?.stdin, "DROP SCHEMA IF EXISTS smoke CASCADE;");
    assert.include(seed?.stdin, "USING hnsw (embedding vector_cosine_ops);");
    assert.include(
      seed?.stdin,
      "USING bm25 (content) WITH (text_config='english');"
    );
    for (const call of step.script.calls) {
      assert.equal(call.command, "kubectl");
      assert.notInclude(call.args.join(" "), password);
      assert.notInclude(call.args.join(" "), encoded);
      assert.isUndefined(call.env);
      assert.isUndefined(call.secrets);
    }
    for (const query of [extensions, indexes, vector, bm25]) {
      assert.deepEqual(query?.args, [...psqlArgs, "-At"]);
      assert.equal(query?.stdin?.split("\n")[0], password);
    }
    assert.equal(seed?.stdin?.split("\n")[0], password);
    assert.include(
      vector?.stdin,
      "ORDER BY embedding <=> '[0.9,0.1,0,0]' LIMIT 1;"
    );
    assert.include(
      bm25?.stdin,
      "to_bm25query('bm25 ranked search','smoke.smoke_docs_bm25_idx')"
    );
    assert.deepEqual(preload?.args, [
      "exec",
      "-n",
      "database",
      "pg-primary-1",
      "--",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "knowledge",
      "-At",
      "-c",
      "SHOW shared_preload_libraries;",
    ]);
    assert.isUndefined(preload?.stdin);
    assert.isEmpty(step.script.results);
  })
);

it.effect(
  "verifies the persisted rows, indexes, and ranked queries using overrides",
  () =>
    Effect.gen(function* checkVerify() {
      const step = fixture(["verify"], verifyResults, {
        PG_CLUSTER: "test-primary",
        PG_DATABASE: "app",
        PG_DB_USER: "app_owner",
        PG_NS: "test-ns",
        PG_SECRET: "app-owner",
      });
      assert.equal(yield* step.program, 0);
      assert.deepEqual(step.stdout, [
        "PASS: test rows survived the restart",
        ...databasePasses,
        "ALL SMOKE CHECKS PASSED",
      ]);
      assert.isEmpty(step.stderr);
      const [cluster, secret, rows] = step.script.calls;
      assert.deepEqual(cluster?.args, [
        "get",
        "cluster",
        "-n",
        "test-ns",
        "test-primary",
        "-o",
        "jsonpath={.status.phase}",
      ]);
      assert.deepEqual(secret?.args, [
        "get",
        "secret",
        "-n",
        "test-ns",
        "app-owner",
        "-o",
        "jsonpath={.data.password}",
      ]);
      assert.deepEqual(rows?.args.slice(2, 5), [
        "-n",
        "test-ns",
        "test-primary-1",
      ]);
      assert.deepEqual(rows?.args.slice(-5), [
        "-U",
        "app_owner",
        "-d",
        "app",
        "-At",
      ]);
      assert.equal(
        rows?.stdin,
        `${password}\nSELECT count(*) FROM smoke.docs;\n`
      );
      assert.isEmpty(step.script.results);
    })
);

it.effect(
  "restarts a healthy primary and polls until it is healthy again",
  () =>
    Effect.gen(function* checkRestart() {
      const step = fixture(
        ["restart"],
        [
          healthy,
          "1",
          "pod deleted\n",
          "pod ready\n",
          starting,
          starting,
          healthy,
          healthy,
        ]
      );
      const fiber = yield* Effect.forkChild(step.program);
      yield* TestClock.adjust("5 seconds");
      assert.equal(step.script.calls.length, 6);
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* Fiber.join(fiber), 0);
      assert.deepEqual(
        step.script.calls.map((call) => call.args),
        [
          getCluster,
          [
            "get",
            "pdb",
            "-n",
            "database",
            "pg-primary-primary",
            "-o",
            "jsonpath={.status.disruptionsAllowed}",
          ],
          ["delete", "pod", "-n", "database", "pg-primary-1", "--wait=false"],
          [
            "wait",
            "-n",
            "database",
            "pod/pg-primary-1",
            "--for=condition=Ready",
            "--timeout=300s",
          ],
          getCluster,
          getCluster,
          getCluster,
          getCluster,
        ]
      );
      assert.isAbove(step.script.calls[3]?.timeoutMs ?? 0, 300_000);
      assert.deepEqual(step.stdout, [
        "PASS: PDB allows one voluntary disruption of the healthy primary",
        "pod deleted",
        "deleted pg-primary-1; waiting for the replacement to become ready...",
        "pod ready",
        "PASS: pod restarted through CNPG graceful shutdown, cluster healthy",
      ]);
      assert.isEmpty(step.stderr);
    })
);

it.effect(
  "checks the phase again after 60 five-second waits and fails if still unhealthy",
  () =>
    Effect.gen(function* checkRestartTimeout() {
      const step = fixture(
        ["restart"],
        [healthy, "1", "", "", ...Array.from({ length: 61 }, () => starting)]
      );
      const fiber = yield* Effect.forkChild(step.program);
      yield* TestClock.adjust("299 seconds");
      assert.equal(step.script.calls.length, 64);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Fiber.join(fiber), 1);
      assert.deepEqual(
        step.script.calls.slice(4).map((call) => call.args),
        Array.from({ length: 61 }, () => getCluster)
      );
      assert.deepEqual(step.stderr, [
        `FAIL: cluster pg-primary not healthy (phase: ${starting})`,
      ]);
    })
);

it.effect("refuses every action on an unhealthy cluster", () =>
  Effect.gen(function* checkUnhealthy() {
    for (const command of ["seed", "restart", "verify"]) {
      const step = fixture([command], [starting]);
      assert.equal(yield* step.program, 1);
      assert.deepEqual(step.stderr, [
        `FAIL: cluster pg-primary not healthy (phase: ${starting})`,
      ]);
      assert.deepEqual(
        step.script.calls.map((call) => call.args),
        [getCluster]
      );
      assert.isEmpty(step.stdout);
    }
  })
);

it.effect(
  "refuses to delete a pod unless the PDB allows exactly one disruption",
  () =>
    Effect.gen(function* checkPdb() {
      for (const allowed of ["", "0", "2"]) {
        const step = fixture(["restart"], [healthy, allowed]);
        assert.equal(yield* step.program, 1);
        assert.deepEqual(step.stderr, [
          `FAIL: PDB allows one voluntary disruption of the healthy primary (got "${allowed}", want "1")`,
        ]);
        assert.lengthOf(step.script.calls, 2);
      }
    })
);

it.effect(
  "refuses an empty or malformed password and derives the default Secret name from PG_CLUSTER",
  () =>
    Effect.gen(function* checkSecret() {
      for (const [secret, message] of [
        ["", "has no password key"],
        ["*", "password is not valid base64"],
      ]) {
        const step = fixture(["seed"], [healthy, secret ?? ""], {
          PG_CLUSTER: "other",
        });
        assert.equal(yield* step.program, 1);
        assert.deepEqual(step.stderr, [
          `FAIL: secret other-knowledge-owner ${message}`,
        ]);
        assert.lengthOf(step.script.calls, 2);
        assert.include(
          step.script.calls[1]?.args ?? [],
          "other-knowledge-owner"
        );
      }
    })
);

it.effect("stops verification at each failed database assertion", () =>
  Effect.gen(function* checkDatabaseFailures() {
    const failures = [
      {
        index: 2,
        message: 'test rows survived the restart (got "3", want "4")',
        value: "3\n",
      },
      {
        index: 3,
        message:
          'both extensions installed (vector, pg_textsearch) (got "1", want "2")',
        value: "1\n",
      },
      {
        index: 4,
        message:
          "pg_textsearch missing from shared_preload_libraries (got: pg_stat_statements)",
        value: "pg_stat_statements\n",
      },
      {
        index: 5,
        message: 'both smoke indexes present (hnsw, bm25) (got "1", want "2")',
        value: "1\n",
      },
      {
        index: 6,
        message:
          'vector similarity ranks the postgres doc first (got "2", want "1")',
        value: "2\n",
      },
      {
        index: 7,
        message:
          'BM25 ranked query via to_bm25query hits the search doc (got "4", want "3")',
        value: "4\n",
      },
    ];
    for (const { index, value, message } of failures) {
      const step = fixture(["verify"], verifyResults.with(index, value));
      assert.equal(yield* step.program, 1);
      assert.deepEqual(step.stderr, [`FAIL: ${message}`]);
      assert.lengthOf(step.script.calls, index + 1);
      assert.notInclude(step.stdout, "ALL SMOKE CHECKS PASSED");
    }
  })
);

it.effect("reports a failed psql command without echoing the password", () =>
  Effect.gen(function* checkPsqlFailure() {
    const step = fixture(
      ["seed"],
      [healthy, encoded, result("", 7, `bad credential ${password}\n`)]
    );
    assert.equal(yield* step.program, 1);
    assert.deepEqual(step.stderr, [
      "bad credential [REDACTED]",
      "FAIL: kubectl exec exited with code 7",
    ]);
    assert.isEmpty(step.stdout);
    assert.lengthOf(step.script.calls, 3);
  })
);

it.effect("reports a process runner failure", () =>
  Effect.gen(function* checkRunnerFailure() {
    const step = fixture(["verify"]);
    assert.equal(yield* step.program, 1);
    assert.deepEqual(step.stderr, [
      "FAIL: fixture: process runner unavailable",
    ]);
  })
);
