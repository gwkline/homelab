import { readFile } from "node:fs/promises";
import process from "node:process";

import {
  reconcileFailureReason,
  reconcileGithubSources,
} from "./ingest/reconcile.ts";

const run = async () => {
  const { env } = process;
  const baseUrl = env["KNOWLEDGE_INGEST_BASE_URL"];
  const tokenFile = env["KNOWLEDGE_INGEST_TOKEN_FILE"];
  if (!baseUrl || !tokenFile) {
    throw new Error("missing ingest configuration");
  }
  const namespace = env["KNOWLEDGE_RECONCILE_NAMESPACE"]?.trim();
  const token = await readFile(tokenFile, "utf-8");
  const summary = await reconcileGithubSources(
    {
      baseUrl,
      token: token.trim(),
    },
    {
      jobTimeoutMs: Number(
        env["KNOWLEDGE_RECONCILE_JOB_TIMEOUT_MS"] ?? "480000"
      ),
      maxFailures: Number(env["KNOWLEDGE_RECONCILE_MAX_FAILURES"] ?? "0"),
      maxStalenessSeconds: Number(
        env["KNOWLEDGE_RECONCILE_MAX_STALENESS_SECONDS"] ?? "3600"
      ),
      ...(namespace ? { namespace } : {}),
    }
  );
  console.log(JSON.stringify(summary));
  return summary.ok ? 0 : 1;
};

try {
  process.exitCode = await run();
} catch (error) {
  console.log(
    JSON.stringify({
      error:
        "reconciliation could not read the ingest sources or configuration",
      ok: false,
      reason: reconcileFailureReason(error),
    })
  );
  process.exitCode = 1;
}
