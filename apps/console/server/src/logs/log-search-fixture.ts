import type { LogSearchEntry } from "@homelab/api/log-search";
import { Clock, Effect, Layer } from "effect";

import { LogSearchService } from "./log-search.ts";

const examples = [
  {
    container: "server",
    line: "WARN query timed out; retrying in 2s",
    namespace: "agents",
    pod: "knowledge-retrieval-6d79d-r47c2",
    service: "knowledge-retrieval",
  },
  {
    container: "runner",
    line: "WARN query timed out; continuing with cached results",
    namespace: "sandbox",
    pod: "factory-run-xb9mt",
    service: "factory-runner",
  },
  {
    container: "server",
    line: "INFO query completed in 42ms",
    namespace: "agents",
    pod: "knowledge-retrieval-6d79d-r47c2",
    service: "knowledge-retrieval",
  },
  {
    container: "console",
    line: "INFO workload inventory refreshed",
    namespace: "agents",
    pod: "console-64875-g5kpd",
    service: "console",
  },
] satisfies readonly Omit<LogSearchEntry, "at">[];

export const LogSearchFixture = Layer.succeed(LogSearchService, (input) =>
  Effect.map(Clock.currentTimeMillis, (now) => ({
    _tag: "available" as const,
    entries: examples
      .map((entry, index) => ({
        ...entry,
        at: `${now - (index + 1) * 10_000}000000`,
      }))
      .filter(
        (entry) =>
          (input.namespace === "" || entry.namespace === input.namespace) &&
          (input.service === "" || entry.service === input.service) &&
          entry.line.includes(input.query)
      ),
  }))
);
