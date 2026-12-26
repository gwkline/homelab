import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { it } from "@effect/vitest";
import { expect } from "vitest";

import { hasLiveDb, queryDatabase, withFreshDatabase } from "./live-db.ts";

/**
 * Runs the real ingest and retrieval entrypoints: boot order on a fresh,
 * empty database, readiness while the database is unreachable, and surviving
 * dropped connections. The live tests need DATABASE_URL with rights to create
 * databases and the vector and pg_textsearch extensions.
 */

const TOKEN = "boot-order-test-token-0123456789";
const RETRIEVAL_ENTRY = path.resolve(
  import.meta.dirname,
  "../../server/retrieval.ts"
);
const INGEST_ENTRY = path.resolve(
  import.meta.dirname,
  "../../server/ingest.ts"
);

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
  });

interface Service {
  base: string;
  output: () => string;
  process: ChildProcess;
}

const startService = async (
  entry: string,
  env: NodeJS.ProcessEnv,
  boundPort?: number
): Promise<Service> => {
  const port = boundPort ?? (await freePort());
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", entry],
    {
      env: { ...process.env, ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf-8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf-8");
  });
  return {
    base: `http://127.0.0.1:${port}`,
    output: () => output,
    process: child,
  };
};

const waitFor = async (
  service: Service,
  route: string,
  expected: number
): Promise<void> => {
  const deadline = Date.now() + 30_000;
  let last = "no response";
  while (Date.now() < deadline) {
    if (service.process.exitCode !== null) {
      throw new Error(
        `service exited ${service.process.exitCode}:\n${service.output()}`
      );
    }
    try {
      const response = await fetch(`${service.base}${route}`);
      if (response.status === expected) {
        return;
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = String(error);
    }
    await sleep(200);
  }
  throw new Error(
    `${route} never returned ${expected} (${last}):\n${service.output()}`
  );
};

const search = (retrieval: Service): Promise<Response> =>
  fetch(`${retrieval.base}/v1/search`, {
    body: JSON.stringify({ query: "restart the postgres primary" }),
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

/** SIGTERM, then the exit code. */
const stop = async (service: Service): Promise<number | null> => {
  if (service.process.exitCode !== null) {
    return service.process.exitCode;
  }
  const exited = new Promise<number | null>((resolve) => {
    service.process.once("exit", resolve);
  });
  service.process.kill("SIGTERM");
  return await exited;
};

const retrievalEnv = (url: string): Record<string, string> => ({
  KNOWLEDGE_RETRIEVAL_DATABASE_URL: url,
  KNOWLEDGE_RETRIEVAL_TOKEN: TOKEN,
});

const ingestEnv = (url: string): Record<string, string> => ({
  KNOWLEDGE_INGEST_DATABASE_URL: url,
  KNOWLEDGE_INGEST_TOKEN: TOKEN,
});

const memoryEnv = {
  ...ingestEnv(""),
  ...retrievalEnv(""),
  DATABASE_URL: undefined,
  KNOWLEDGE_INGEST_WORKER: "false",
  KNOWLEDGE_SEED_FILE: undefined,
};

for (const name of ["ingest", "retrieval"]) {
  const bundle = path.resolve(import.meta.dirname, `../../dist/${name}.js`);

  it.concurrent(`${name} serves its OpenAPI document and shuts down cleanly`, async () => {
    const service = await startService(bundle, memoryEnv);
    const closed = once(service.process, "close");
    try {
      await waitFor(service, "/healthz", 200);
      const response = await fetch(`${service.base}/openapi.json`);
      assert.equal(response.status, 200);
      const apiPath = name === "ingest" ? "/v1/ingest" : "/v1/search";
      expect(await response.json()).toMatchObject({
        paths: { [apiPath]: { post: expect.any(Object) } },
      });

      const missing = await fetch(`${service.base}/not-a-route`);
      assert.equal(missing.status, 404);
    } finally {
      assert.equal(await stop(service), 0, service.output());
    }
    await closed;
    assert.match(service.output(), /"msg":"listening"/u);
    assert.match(service.output(), /"msg":"shutdown"[^\n]*"signal":"SIGTERM"/u);
  }, 35_000);

  it.concurrent(`${name} reports a startup failure if its port is occupied`, async () => {
    const blocker = createServer().listen(0);
    try {
      await once(blocker, "listening");
      const address = blocker.address();
      assert.ok(address !== null && typeof address !== "string");
      const service = await startService(bundle, memoryEnv, address.port);
      try {
        const [code] = await once(service.process, "close");
        assert.equal(code, 1, service.output());
        assert.match(service.output(), /"msg":"startup failed"/u);
        assert.doesNotMatch(service.output(), /"msg":"listening"/u);
      } finally {
        service.process.kill();
      }
    } finally {
      blocker.close();
    }
  });
}

it.skipIf(!hasLiveDb)(
  "retrieval first: it waits on an empty database until ingest migrates",
  { concurrent: true, timeout: 120_000 },
  async () => {
    await withFreshDatabase(async (url) => {
      const retrieval = await startService(RETRIEVAL_ENTRY, retrievalEnv(url));
      let ingest: Service | null = null;
      try {
        await waitFor(retrieval, "/healthz", 200);
        assert.equal((await search(retrieval)).status, 503);

        const tables = await queryDatabase(
          url,
          "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'"
        );
        assert.equal(tables[0]?.["n"], 0, "retrieval created nothing");

        ingest = await startService(INGEST_ENTRY, ingestEnv(url));
        await waitFor(ingest, "/readyz", 200);
        const served = await search(retrieval);
        assert.equal(served.status, 200);
        const body = (await served.json()) as { mode?: string };
        assert.equal(body.mode, "bm25", "no embedding provider is configured");
      } finally {
        await stop(retrieval);
        if (ingest !== null) {
          await stop(ingest);
        }
      }
    });
  }
);

it.skipIf(!hasLiveDb)(
  "ingest first, two replicas racing the migration: retrieval serves at once",
  { concurrent: true, timeout: 120_000 },
  async () => {
    await withFreshDatabase(async (url) => {
      const replicas = await Promise.all([
        startService(INGEST_ENTRY, ingestEnv(url)),
        startService(INGEST_ENTRY, ingestEnv(url)),
      ]);
      let retrieval: Service | null = null;
      try {
        await Promise.all(
          replicas.map((replica) => waitFor(replica, "/readyz", 200))
        );
        retrieval = await startService(RETRIEVAL_ENTRY, retrievalEnv(url));
        await waitFor(retrieval, "/healthz", 200);
        assert.equal((await search(retrieval)).status, 200);
      } finally {
        await Promise.all(replicas.map(stop));
        if (retrieval !== null) {
          await stop(retrieval);
        }
      }
    });
  }
);

it.concurrent(
  "retrieval stays up but NotReady while its database is unreachable",
  {
    timeout: 60_000,
  },
  async () => {
    const deadPort = await freePort();
    const retrieval = await startService(
      RETRIEVAL_ENTRY,
      retrievalEnv(
        `postgresql://knowledge:unused@127.0.0.1:${deadPort}/knowledge`
      )
    );
    try {
      await waitFor(retrieval, "/healthz", 200);
      assert.equal((await fetch(`${retrieval.base}/readyz`)).status, 503);
      assert.equal((await search(retrieval)).status, 503);
      assert.equal(retrieval.process.exitCode, null, retrieval.output());
    } finally {
      await stop(retrieval);
    }
    assert.equal(retrieval.process.exitCode, 0, "SIGTERM exits cleanly");
  }
);

it.skipIf(!hasLiveDb)(
  "terminated database connections crash neither service",
  { concurrent: true, timeout: 120_000 },
  async () => {
    await withFreshDatabase(async (url) => {
      const ingest = await startService(INGEST_ENTRY, ingestEnv(url));
      let retrieval: Service | null = null;
      try {
        await waitFor(ingest, "/readyz", 200);
        retrieval = await startService(RETRIEVAL_ENTRY, retrievalEnv(url));
        await waitFor(retrieval, "/readyz", 200);
        // Leaves idle clients in both pools, the case that used to crash.
        assert.equal((await search(retrieval)).status, 200);

        const killed = await queryDatabase(
          url,
          `SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity
           WHERE datname = current_database()
             AND application_name IN ('knowledge-ingest', 'knowledge-retrieval')`
        );
        assert.ok(Number(killed[0]?.["n"]) >= 2, "both pools held connections");

        await sleep(1000);
        assert.equal(ingest.process.exitCode, null, ingest.output());
        assert.equal(retrieval.process.exitCode, null, retrieval.output());
        await waitFor(ingest, "/readyz", 200);
        await waitFor(retrieval, "/readyz", 200);
        assert.equal((await search(retrieval)).status, 200);
      } finally {
        await stop(ingest);
        if (retrieval !== null) {
          await stop(retrieval);
        }
      }
      assert.equal(
        ingest.process.exitCode,
        0,
        "ingest drains and exits cleanly"
      );
      assert.equal(retrieval?.process.exitCode, 0, "retrieval exits cleanly");
    });
  }
);
