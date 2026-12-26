import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Process } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import {
  DateTime,
  Data,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { restoreJob } from "./restore-job.ts";

class VerifyError extends Data.TaggedError("VerifyError")<{
  readonly code: number;
  readonly message: string;
}> {}

const fail = (message: string, code = 1) => new VerifyError({ code, message });

interface Output {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
}

const scratchName = Schema.String.check(
  Schema.isPattern(/^[a-z_][a-z0-9_]{0,62}$/u)
);
const reservedDatabases = new Set(["postgres", "template0", "template1"]);
const tables = `SELECT schemaname||'.'||tablename FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1;`;
const rowCounts = `SELECT n.nspname||'.'||c.relname||'|'||
    (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema')
    ORDER BY 1;`;
const smokeTable = "smoke.docs";
const vectorQuery =
  "SELECT id FROM smoke.docs ORDER BY embedding <=> '[0.9,0.1,0,0]' LIMIT 1;";
const bm25Query =
  "SELECT id FROM smoke.docs ORDER BY content <@> to_bm25query('bm25 ranked search','smoke.smoke_docs_bm25_idx') LIMIT 1;";

const reportDiff = Effect.fnUntraced(function* reportDiff(
  source: string,
  restored: string,
  output: Output
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const dir = yield* fs.makeTempDirectoryScoped();
  const original = path.join(dir, "source");
  const copy = path.join(dir, "restored");
  yield* fs.writeFileString(original, source);
  yield* fs.writeFileString(copy, restored);
  const child = yield* spawner.spawn(
    ChildProcess.make("diff", [original, copy], { stderr: "inherit" })
  );
  const [text] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
    { concurrency: "unbounded" }
  );
  output.stdout(text);
});

export const verifyBackup = Effect.fnUntraced(function* verifyBackup(
  env: Readonly<Record<string, string | undefined>>,
  output: Output
) {
  const namespace = env.PG_NS || "database";
  const cluster = env.PG_CLUSTER || "pg-primary";
  const source = env.PG_DATABASE || "knowledge";
  const scratch = env.RESTORE_DB || "knowledge_restore_test";
  if (
    !Schema.is(scratchName)(scratch) ||
    scratch === source ||
    reservedDatabases.has(scratch)
  ) {
    return yield* fail(
      "RESTORE_DB must be a distinct, non-system PostgreSQL identifier (lowercase ASCII, up to 63 characters)"
    );
  }

  const stamp = DateTime.formatIso(yield* DateTime.now)
    .slice(0, 23)
    .replaceAll(/\D/gu, "");
  const backup = `pg-backup-verify-${stamp}`;
  const restore = `pg-restore-verify-${stamp}`;
  const runner = yield* Process;

  const kubectl = Effect.fnUntraced(function* kubectl(
    args: readonly string[],
    stdin?: string,
    timeoutMs = 35_000
  ) {
    const result = yield* runner
      .run({
        args: ["-n", namespace, ...args],
        command: "kubectl",
        ...(stdin === undefined ? {} : { stdin }),
        timeoutMs,
      })
      .pipe(
        Effect.mapError((error) =>
          fail(error.message, error.kind === "spawn" ? 127 : 1)
        )
      );
    if (result.stderr !== "") {
      output.stderr(result.stderr);
    }
    if (result.exitCode !== 0) {
      return yield* fail("", result.exitCode);
    }
    return result.stdout;
  });
  const kc = (args: readonly string[], stdin?: string) =>
    kubectl(["--request-timeout=30s", ...args], stdin);
  const primary = Effect.fnUntraced(function* primary() {
    for (const roleLabel of ["cnpg.io/instanceRole", "role"]) {
      const names = (yield* kc([
        "get",
        "pods",
        "-l",
        `cnpg.io/cluster=${cluster},${roleLabel}=primary`,
        "-o",
        'jsonpath={range .items[*]}{.metadata.name}{"\\n"}{end}',
      ])).trim();
      if (names.includes("\n")) {
        return yield* fail(
          `multiple primary pods found for ${cluster} in ${namespace}`
        );
      }
      if (names !== "") {
        return names;
      }
    }
    return yield* fail(`no primary pod found for ${cluster} in ${namespace}`);
  });
  const sql = Effect.fnUntraced(function* sql(db: string, statement: string) {
    const pod = yield* primary();
    return yield* kubectl(
      [
        "exec",
        pod,
        "--",
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        db,
        "-At",
        "-c",
        statement,
      ],
      undefined,
      600_000
    );
  });
  const logs = (job: string) =>
    kc(["logs", `job/${job}`]).pipe(
      Effect.tap((text) => Effect.sync(() => output.stdout(text)))
    );
  const waitJob = Effect.fnUntraced(function* waitJob(
    job: string,
    seconds: number
  ) {
    const status = (type: "Complete" | "Failed") =>
      kc([
        "get",
        "job",
        job,
        "-o",
        `jsonpath={.status.conditions[?(@.type=="${type}")].status}`,
      ]).pipe(Effect.orElseSucceed(() => ""));
    for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
      if ((yield* status("Complete")).trimEnd() === "True") {
        return;
      }
      if ((yield* status("Failed")).trimEnd() === "True") {
        yield* logs(job).pipe(Effect.ignore);
        return yield* fail(`job ${job} failed`);
      }
      yield* Effect.sleep("5 seconds");
    }
    yield* logs(job).pipe(Effect.ignore);
    return yield* fail(`timed out waiting for job ${job}`);
  });

  const compare = Effect.fnUntraced(function* compare() {
    const sourceTables = yield* sql(source, tables);
    const restoredTables = yield* sql(scratch, tables);
    const sourceCounts = yield* sql(source, rowCounts);
    const restoredCounts = yield* sql(scratch, rowCounts);
    output.stdout(`--- source row counts ---\n${sourceCounts}`);
    if (sourceTables !== restoredTables) {
      yield* Effect.scoped(
        reportDiff(sourceTables, restoredTables, output)
      ).pipe(Effect.ignore);
      return yield* fail(`table lists differ between ${source} and ${scratch}`);
    }
    if (sourceCounts !== restoredCounts) {
      yield* Effect.scoped(
        reportDiff(sourceCounts, restoredCounts, output)
      ).pipe(Effect.ignore);
      return yield* fail(`row counts differ between ${source} and ${scratch}`);
    }
    if (sourceTables.split("\n").includes(smokeTable)) {
      const vector = (yield* sql(scratch, vectorQuery)).trimEnd();
      if (vector !== "1") {
        return yield* fail(
          `restored HNSW index did not rank the postgres doc first (got: ${vector})`
        );
      }
      const bm25 = (yield* sql(scratch, bm25Query)).trimEnd();
      if (bm25 !== "3") {
        return yield* fail(
          `restored BM25 index did not rank the search doc first (got: ${bm25})`
        );
      }
      output.stdout(
        "PASS: restored HNSW and BM25 indexes answer ranked queries\n"
      );
    }
  });

  yield* kc(["get", "cronjob", "pg-backup"]).pipe(
    Effect.mapError(() => fail(`cronjob pg-backup not found in ${namespace}`))
  );
  yield* kc(["create", "job", "--from=cronjob/pg-backup", backup]);
  yield* waitJob(backup, 300);
  output.stdout("--- backup job log ---\n");
  yield* logs(backup);

  const image = (yield* kc([
    "get",
    "job",
    backup,
    "-o",
    'jsonpath={.spec.template.spec.initContainers[?(@.name=="pg-backup")].image}{.spec.template.spec.containers[?(@.name=="pg-backup")].image}',
  ])).trimEnd();
  if (image === "") {
    return yield* fail("cannot read the pg-backup image");
  }
  const manifest = yield* restoreJob({
    cluster,
    image,
    name: restore,
    namespace,
    scratch,
  }).pipe(Effect.mapError(() => fail("cannot encode the restore Job")));
  const cleanup = Effect.fnUntraced(function* cleanup(
    release: Effect.Effect<unknown, VerifyError>,
    exit: Exit.Exit<unknown, unknown>
  ) {
    const result = yield* Effect.result(release);
    if (Result.isFailure(result)) {
      const error = result.failure;
      output.stderr(
        `FAIL: cleanup: ${error.message || `kubectl exited with code ${error.code}`}\n`
      );
      if (Exit.isSuccess(exit)) {
        return yield* error;
      }
    }
  });

  // CREATE, not a preemptive DROP: a pre-existing database is never ours.
  yield* Effect.acquireUseRelease(
    sql("postgres", `CREATE DATABASE "${scratch}" OWNER knowledge_owner;`),
    () =>
      Effect.gen(function* restoreIntoScratch() {
        yield* sql(scratch, "CREATE EXTENSION IF NOT EXISTS vector;");
        yield* sql(scratch, "CREATE EXTENSION IF NOT EXISTS pg_textsearch;");
        yield* Effect.acquireUseRelease(
          kc(["create", "-f", "-"], manifest),
          () =>
            Effect.gen(function* verifyRestoreJob() {
              yield* waitJob(restore, 600);
              output.stdout("--- restore job log ---\n");
              yield* logs(restore);
              yield* compare();
            }),
          (_, exit) =>
            cleanup(kc(["delete", "job", restore, "--ignore-not-found"]), exit)
        );
      }),
    (_, exit) =>
      cleanup(
        sql("postgres", `DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE);`),
        exit
      )
  );
  output.stdout(`PASS: backup run + restore test into ${scratch} succeeded\n`);
});

const [, entry] = process.argv;
if (
  entry !== undefined &&
  pathToFileURL(realpathSync(entry)).href === import.meta.url
) {
  const output: Output = {
    stderr: (text) => {
      process.stderr.write(text);
    },
    stdout: (text) => {
      process.stdout.write(text);
    },
  };
  NodeRuntime.runMain(
    verifyBackup(process.env, output).pipe(
      Effect.matchEffect({
        onFailure: (error: VerifyError) =>
          Effect.sync(() => {
            if (error.message !== "") {
              output.stderr(`FAIL: ${error.message}\n`);
            }
            process.exitCode = error.code;
          }),
        onSuccess: () => Effect.void,
      }),
      Effect.provide(ProcessLive.pipe(Layer.provideMerge(NodeServices.layer)))
    )
  );
}
