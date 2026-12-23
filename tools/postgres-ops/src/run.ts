import type { CommandSpec } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Console, Effect, Schema } from "effect";

const HEALTHY = "Cluster in healthy state";
const EXPECTED_ROWS = "4";
const SEED_SQL = `CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_textsearch;
DROP SCHEMA IF EXISTS smoke CASCADE;
CREATE SCHEMA smoke;
CREATE TABLE smoke.docs (
    id        bigserial PRIMARY KEY,
    content   text NOT NULL,
    embedding vector(4) NOT NULL
);
INSERT INTO smoke.docs (content, embedding) VALUES
    ('postgres storage and search', '[1,0,0,0]'),
    ('vector similarity with pgvector', '[0,1,0,0]'),
    ('bm25 ranked full text search', '[0,0,1,0]'),
    ('cooking recipe for sourdough bread', '[0,0,0,1]');
CREATE INDEX smoke_docs_vec_idx
    ON smoke.docs USING hnsw (embedding vector_cosine_ops);
CREATE INDEX smoke_docs_bm25_idx
    ON smoke.docs USING bm25 (content) WITH (text_config='english');
`;

const trimNewlines = (text: string): string => text.replace(/\n+$/u, "");
const redact = (text: string, password?: string): string =>
  password === undefined ? text : text.replaceAll(password, "[REDACTED]");
const printOutput = (text: string) =>
  text === "" ? Effect.void : Console.log(text);

interface KubectlOptions extends Pick<CommandSpec, "stdin" | "timeoutMs"> {
  readonly password?: string;
  readonly quietStderr?: boolean;
}

const kubectl = Effect.fnUntraced(function* runKubectl(
  args: readonly string[],
  options: KubectlOptions = {}
) {
  const runner = yield* Process;
  const { password, quietStderr, ...spec } = options;
  const command = `kubectl ${args[0]}`;
  const result = yield* runner
    .run({ ...spec, args, command: "kubectl" })
    .pipe(Effect.mapError((error) => error.message));
  if (!quietStderr && result.stderr !== "") {
    yield* Console.error(redact(trimNewlines(result.stderr), password));
  }
  if (result.exitCode !== 0) {
    return yield* Effect.fail(`${command} exited with code ${result.exitCode}`);
  }
  return trimNewlines(result.stdout);
});

const assertEqual = (
  actual: string,
  expected: string,
  label: string,
  password?: string
) =>
  actual === expected
    ? Console.log(`PASS: ${label}`)
    : Effect.fail(
        `${label} (got "${redact(actual, password)}", want "${expected}")`
      );

const readConfig = (env: NodeJS.ProcessEnv) => {
  const cluster = env.PG_CLUSTER || "pg-primary";
  return {
    cluster,
    database: env.PG_DATABASE || "knowledge",
    namespace: env.PG_NS || "database",
    pod: `${cluster}-1`,
    secret: env.PG_SECRET || `${cluster}-knowledge-owner`,
    user: env.PG_DB_USER || "knowledge_owner",
  };
};

const smokeOperations = (config: ReturnType<typeof readConfig>) => {
  const { cluster, database, namespace, pod, secret, user } = config;
  const get = (kind: string, name: string, path: string, quietStderr = false) =>
    kubectl(["get", kind, "-n", namespace, name, "-o", `jsonpath={${path}}`], {
      quietStderr,
    });
  const phase = get("cluster", cluster, ".status.phase");
  const checkHealthy = phase.pipe(
    Effect.flatMap((current) =>
      current === HEALTHY
        ? Effect.void
        : Effect.fail(`cluster ${cluster} not healthy (phase: ${current})`)
    )
  );
  const loadPassword = Effect.gen(function* readPassword() {
    const encoded = yield* get("secret", secret, ".data.password", true);
    const password = yield* Schema.decodeEffect(Schema.StringFromBase64)(
      encoded
    ).pipe(
      Effect.map(trimNewlines),
      Effect.mapError(() => `secret ${secret} password is not valid base64`)
    );
    if (password === "") {
      return yield* Effect.fail(`secret ${secret} has no password key`);
    }
    return password;
  });

  // The owner connects over TCP+SCRAM, with the password on stdin, never argv.
  const psqlExec = (password: string, sql: string, ...options: string[]) =>
    kubectl(
      [
        "exec",
        "-i",
        "-n",
        namespace,
        pod,
        "--",
        "sh",
        "-c",
        'IFS= read -r PGPASSWORD && export PGPASSWORD && exec psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 "$@"',
        "psql",
        "-U",
        user,
        "-d",
        database,
        ...options,
      ],
      { password, stdin: `${password}\n${sql}` }
    );

  // PostgreSQL 18.7 restricts SHOW shared_preload_libraries to privileged roles.
  const superQuery = (sql: string) =>
    kubectl([
      "exec",
      "-n",
      namespace,
      pod,
      "--",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      database,
      "-At",
      "-c",
      sql,
    ]);

  const query = (password: string, sql: string) =>
    psqlExec(password, `${sql}\n`, "-At");

  const checkDatabase = Effect.fnUntraced(function* checkDatabaseState(
    password: string
  ) {
    const extensions = yield* query(
      password,
      "SELECT count(*) FROM pg_extension WHERE extname IN ('vector','pg_textsearch');"
    );
    yield* assertEqual(
      extensions,
      "2",
      "both extensions installed (vector, pg_textsearch)",
      password
    );

    const libs = yield* superQuery("SHOW shared_preload_libraries;");
    if (!libs.includes("pg_textsearch")) {
      return yield* Effect.fail(
        `pg_textsearch missing from shared_preload_libraries (got: ${libs})`
      );
    }
    yield* Console.log(`PASS: shared_preload_libraries = ${libs}`);

    const indexes = yield* query(
      password,
      `SELECT count(*) FROM pg_indexes
     WHERE schemaname = 'smoke'
       AND indexname IN ('smoke_docs_vec_idx','smoke_docs_bm25_idx');`
    );
    yield* assertEqual(
      indexes,
      "2",
      "both smoke indexes present (hnsw, bm25)",
      password
    );

    const vector = yield* query(
      password,
      `SELECT id FROM smoke.docs
     ORDER BY embedding <=> '[0.9,0.1,0,0]' LIMIT 1;`
    );
    yield* assertEqual(
      vector,
      "1",
      "vector similarity ranks the postgres doc first",
      password
    );

    const bm25 = yield* query(
      password,
      `SELECT id FROM smoke.docs
     ORDER BY content <@> to_bm25query('bm25 ranked search','smoke.smoke_docs_bm25_idx')
     LIMIT 1;`
    );
    yield* assertEqual(
      bm25,
      "3",
      "BM25 ranked query via to_bm25query hits the search doc",
      password
    );
  });

  const seed = Effect.gen(function* seedSmoke() {
    yield* checkHealthy;
    const password = yield* loadPassword;
    yield* psqlExec(password, SEED_SQL).pipe(
      Effect.flatMap((text) => printOutput(redact(text, password)))
    );
    yield* checkDatabase(password);
    yield* Console.log(
      `seeded ${EXPECTED_ROWS} rows in ${namespace}/${database} (schema smoke)`
    );
  });

  const restart = Effect.gen(function* restartSmoke() {
    yield* checkHealthy;
    const allowed = yield* get(
      "pdb",
      `${cluster}-primary`,
      ".status.disruptionsAllowed"
    );
    yield* assertEqual(
      allowed,
      "1",
      "PDB allows one voluntary disruption of the healthy primary"
    );

    // Pod deletion bypasses eviction; the assertion above records PDB behavior.
    yield* kubectl([
      "delete",
      "pod",
      "-n",
      namespace,
      pod,
      "--wait=false",
    ]).pipe(Effect.flatMap(printOutput));
    yield* Console.log(
      `deleted ${pod}; waiting for the replacement to become ready...`
    );
    yield* kubectl(
      [
        "wait",
        "-n",
        namespace,
        `pod/${pod}`,
        "--for=condition=Ready",
        "--timeout=300s",
      ],
      { timeoutMs: 310_000 }
    ).pipe(Effect.flatMap(printOutput));

    for (let attempt = 0; attempt < 60; attempt += 1) {
      if ((yield* phase) === HEALTHY) {
        break;
      }
      yield* Effect.sleep("5 seconds");
    }
    yield* checkHealthy;
    yield* Console.log(
      "PASS: pod restarted through CNPG graceful shutdown, cluster healthy"
    );
  });

  const verify = Effect.gen(function* verifySmoke() {
    yield* checkHealthy;
    const password = yield* loadPassword;
    const rows = yield* query(password, "SELECT count(*) FROM smoke.docs;");
    yield* assertEqual(
      rows,
      EXPECTED_ROWS,
      "test rows survived the restart",
      password
    );
    yield* checkDatabase(password);
    yield* Console.log("ALL SMOKE CHECKS PASSED");
  });

  return { restart, seed, verify };
};

export const runSmoke = Effect.fnUntraced(function* smokeProgram(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  program = "tools/postgres-ops/src/smoke.ts"
) {
  const [command] = args;
  if (
    args.length !== 1 ||
    (command !== "seed" && command !== "restart" && command !== "verify")
  ) {
    yield* Console.error(`usage: ${program} seed|restart|verify`);
    return 2;
  }

  return yield* smokeOperations(readConfig(env))[command].pipe(
    Effect.as(0),
    Effect.catch((error) => Console.error(`FAIL: ${error}`).pipe(Effect.as(1)))
  );
});
