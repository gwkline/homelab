// Declared Console performance limits and their owning measurements.
// A value is an enforced budget only when its meter below compares
// against it; observations and harness timeouts are not product budgets.
export const BUDGETS = {
  // Enforced by perf/bundle.ts. Includes every emitted browser JS
  // chunk, including lazy routes; the limit is expressed in KiB.
  bundleRawKib: 650,
  // Enforced by perf/bundle.ts. Gzip each JavaScript file in the
  // index.html static import closure and sum those compressed sizes.
  initialJavascriptGzipBytes: 200_000,
  // Enforced by perf/soak.ts using Linux /proc VmHWM and VmRSS after
  // 2,000 consumed readyz responses against the isolated fixture server.
  serverRssMiB: 300,
  // Enforced by perf/fps.ts during a two-second browser scroll sample.
  tableFpsFloor: 40,
  // Workload for perf/fps.ts, not a separate performance limit.
  tableRows: 10_000,
} as const;

// No startup-latency or browser-transfer-size ceiling is declared today.
// production-smoke.ts checks that the bundled server becomes ready within
// its 20-second harness deadline and reports cold production asset transfers;
// neither result is compared with a performance budget.
