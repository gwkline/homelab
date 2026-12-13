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
  // Enforced by production-lifecycle.ts across five fresh bundled-server
  // boots through /readyz. 2s allows >10x the baseline ~140ms observed on
  // CI-class hardware while still catching multi-second startup regressions.
  productionReadyMs: 2_000,
} as const;

// The 20s production-smoke deadline remains a liveness timeout; it is not
// the 2s readiness latency budget. Browser transfer remains observational.
