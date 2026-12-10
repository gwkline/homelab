// The console's performance budgets (SP-24), written down in one
// place so CI enforces exactly what the rebuild promised. Every
// number is a ceiling or floor a person chose; when one breaks, the
// breaker reads the name and decides whether the budget or the code
// is wrong — never silently move one in a fix commit.
export const BUDGETS = {
  // The whole web bundle, raw: the panel's rebuilt replacement must
  // stay a fast first load on the tailnet.
  bundleRawKib: 450,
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
