// The console's performance budgets (SP-24), written down in one
// place so CI enforces exactly what the rebuild promised. Every
// number is a ceiling or floor a person chose; when one breaks, the
// breaker reads the name and decides whether the budget or the code
// is wrong — never silently move one in a fix commit.
export const BUDGETS = {
  // The whole web bundle, raw: the panel's rebuilt replacement must
  // stay a fast first load on the tailnet. Re-anchored twice as the
  // deliberately-shipped design system grew: 450 (the shell and the
  // machines page) → 550 when the first DS wave landed nine gallery
  // primitives (471 on the head) → 650 when the second wave and the
  // table states completed the core vocabulary (584 on the head, the
  // gallery riding ~24 sections). The gallery is a live design
  // reference on the deployed app and Rollup will not shake its
  // side-effectful chain — so the ceiling follows the vocabulary's
  // real weight, and CI re-measures it on every push, which is what
  // makes it a ceiling.
  bundleRawKib: 650,
  initialJavascriptGzipBytes: 200_000,
  // The server's resident set after a soak of real requests against
  // the fixture boundaries: small, because one process serves the
  // whole console.
  serverRssMiB: 300,
  // The machines table scrolling ten thousand rows: virtualized means
  // the frame rate must not care. Below the floor is a regression in
  // the table, not a slow machine — the floor is low enough for CI's
  // noisy runners and high enough to catch a lost virtualization.
  tableFpsFloor: 40,
  // How many rows the frame-rate benchmark drives.
  tableRows: 10_000,
} as const;
