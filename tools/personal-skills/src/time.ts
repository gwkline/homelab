import { DateTime, Effect } from "effect";

// The shell receipts and status used `date -u '+%Y-%m-%dT%H:%M:%SZ'`;
// toISOString carries milliseconds, which the old consumers never saw.
export const nowIso: Effect.Effect<string> = DateTime.now.pipe(
  Effect.map((now) => DateTime.formatIso(now).replace(/\.\d{3}Z$/u, "Z"))
);
