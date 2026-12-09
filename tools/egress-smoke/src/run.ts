import { Effect } from "effect";

import type { EgressSettings } from "./config.ts";
import type { Check } from "./evaluate.ts";
import { evaluateDns, evaluateHttps, evaluateTcp } from "./evaluate.ts";
import { Probe } from "./probe.ts";
import type { Targets } from "./targets.ts";

// Runs the catalogue in the old probe's order: DNS first, then every TCP
// target, then the HTTPS round-trip. Sequential by design: a smoke test that
// fired every probe at once would blur which target used the shared deadline.
export const runChecks = Effect.fnUntraced(function* runChecks(
  targets: Targets,
  settings: EgressSettings
): Effect.fn.Return<readonly Check[], never, Probe> {
  const probe = yield* Probe;
  const checks: Check[] = [];

  const dns = yield* probe.dns(targets.dns.host);
  checks.push(evaluateDns(targets.dns, dns));

  for (const target of targets.tcp) {
    const outcome = yield* probe.tcp(
      target.host,
      target.port,
      settings.timeoutMs
    );
    checks.push(evaluateTcp(target, outcome));
  }

  const https = yield* probe.https(targets.https.url, settings.timeoutMs);
  checks.push(evaluateHttps(targets.https, https));

  return checks;
});
