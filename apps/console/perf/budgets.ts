// Declared Console performance limits and their owning measurements.
// A value is an enforced budget only when its meter below compares
// against it; observations and harness timeouts are not product budgets.
export const BUDGETS = {
  // Enforced by perf/bundle.ts across every emitted JS chunk, including
  // lazy routes. This aggregate ceiling leaves room for the shipped gallery
  // while the separate startup gzip limit protects the initial import path.
  bundleRawKib: 1024,
  // Enforced by perf/bundle.ts. Gzip each JavaScript file in the
  // index.html static import closure and sum those compressed sizes.
  initialJavascriptGzipBytes: 200_000,
  // Enforced by production-lifecycle.ts across five fresh bundled-server
  // boots through /readyz. 2s allows about 10x the measured 195ms maximum
  // while still catching multi-second startup regressions.
  productionReadyMs: 2000,
  // Enforced by perf/soak.ts using Linux /proc VmHWM and VmRSS after
  // 2,000 consumed readyz responses against the isolated fixture server.
  serverRssMiB: 300,
  // Enforced by perf/fps.ts during a two-second browser scroll sample.
  tableFpsFloor: 40,
  // Workload for perf/fps.ts, not a separate performance limit.
  tableRows: 10_000,
} as const;

// The 20s production-smoke deadline remains a liveness timeout; it is not
// the 2s readiness latency budget. Browser transfer remains observational.
