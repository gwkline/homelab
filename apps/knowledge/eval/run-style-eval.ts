import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { KnowledgeSearchResponse } from "@homelab/domain/knowledge";
import { Schema } from "effect";

import { meanMetricSet, metricsFor } from "./metrics.ts";
import {
  passesStyleThresholds,
  runStyleFixtureEval,
  STYLE_THRESHOLDS,
  STYLE_TOP_K,
} from "./style-corpus.ts";

const Holdout = Schema.NonEmptyArray(
  Schema.Struct({
    query: Schema.NonEmptyString.check(Schema.isMaxLength(2000)),
    relevantPaths: Schema.NonEmptyArray(Schema.NonEmptyString),
  })
);

const runHoldout = async (path: string) => {
  const cases = Schema.decodeUnknownSync(Holdout)(
    JSON.parse(await readFile(path, "utf-8"))
  );
  const base = URL.parse(
    process.env["KNOWLEDGE_BASE_URL"] ??
      "http://knowledge-retrieval-http.agents.svc:3000"
  );
  const tokenFile = process.env["KNOWLEDGE_API_TOKEN_FILE"];
  const token = (
    process.env["KNOWLEDGE_API_TOKEN"] ??
    (tokenFile ? await readFile(tokenFile, "utf-8") : "")
  ).trim();
  const namespace = process.env["STYLE_CORPUS_NAMESPACE"] ?? "style-corpus";
  if (
    !base ||
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    !token ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(namespace)
  ) {
    throw new Error("Invalid holdout settings");
  }
  const observations = [];
  const modes = new Set<string>();
  for (const { query, relevantPaths } of cases) {
    // oxlint-disable-next-line no-await-in-loop -- isolate requests during holdout scoring
    const response = await fetch(new URL("/v1/search", base), {
      body: JSON.stringify({ namespace, query, topK: STYLE_TOP_K }),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // oxlint-disable-next-line no-await-in-loop -- finish this request before leaving the eval
      await response.body?.cancel();
      throw new Error("Holdout search failed");
    }
    // oxlint-disable-next-line no-await-in-loop -- finish this request before scoring the next one
    const body: unknown = await response.json();
    const result = Schema.decodeUnknownSync(KnowledgeSearchResponse)(body);
    if (
      result.namespace !== namespace ||
      result.results.some((hit) => hit.namespace !== namespace)
    ) {
      throw new Error("Knowledge returned a different corpus");
    }
    modes.add(result.mode);
    const paths = result.results
      .slice(0, STYLE_TOP_K)
      .map(({ source }) => source.path ?? "");
    const seen = new Set<string>();
    const ranked = paths.map((value) => {
      if (seen.has(value)) {
        return "";
      }
      seen.add(value);
      return value;
    });
    observations.push(
      metricsFor(ranked, [...new Set(relevantPaths)], STYLE_TOP_K)
    );
  }
  const scores = meanMetricSet(observations);
  return {
    dataset: "private-holdout",
    k: STYLE_TOP_K,
    modes: [...modes],
    passed: passesStyleThresholds(scores),
    queries: cases.length,
    scores,
    thresholds: STYLE_THRESHOLDS,
  };
};

const main = async () => {
  const { values } = parseArgs({ options: { "held-out": { type: "string" } } });
  const report = values["held-out"]
    ? await runHoldout(values["held-out"])
    : runStyleFixtureEval();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) {
    process.exitCode = 1;
  }
};

try {
  await main();
} catch {
  process.stderr.write(
    "Style eval failed; check the arguments, data, or Knowledge availability.\n"
  );
  process.exitCode = 1;
}
