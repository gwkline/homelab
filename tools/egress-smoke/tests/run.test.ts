/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { egressDefaults } from "../src/config.ts";
import type { TcpOutcome } from "../src/outcome.ts";
import type { ProbeShape } from "../src/probe.ts";
import { Probe } from "../src/probe.ts";
import { formatReport } from "../src/report.ts";
import { runChecks } from "../src/run.ts";
import { buildTargets } from "../src/targets.ts";

const PUBLIC_HOSTS = new Set([
  "github.com",
  "raw.githubusercontent.com",
  "registry.npmjs.org",
  "openrouter.ai",
]);

const passingOutcome = (host: string): TcpOutcome =>
  PUBLIC_HOSTS.has(host) ? { _tag: "Open" } : { _tag: "Timeout" };

const passingProbe: ProbeShape = {
  dns: () => Effect.succeed({ _tag: "Resolved" }),
  https: () => Effect.succeed({ _tag: "Responded", status: 200 }),
  tcp: (host) => Effect.succeed(passingOutcome(host)),
};

const run = (probe: ProbeShape) =>
  runChecks(buildTargets(egressDefaults, "10.42.0.1"), egressDefaults).pipe(
    Effect.provideService(Probe, probe)
  );

it.effect("a healthy policy passes every catalogue entry", () =>
  Effect.gen(function* () {
    const checks = yield* run(passingProbe);
    assert.lengthOf(checks, 14);
    assert.deepEqual(
      checks.filter((check) => !check.pass),
      []
    );
    const report = formatReport("10.42.0.1", checks);
    assert.equal(report.exitCode, 0);
    assert.deepEqual(report.stderr, [
      "[egress-smoke] all checks matched expectations",
    ]);
  })
);

it.effect("a required destination that times out fails the run", () =>
  Effect.gen(function* () {
    const checks = yield* run({
      ...passingProbe,
      tcp: (host) =>
        Effect.succeed(
          host === "github.com"
            ? { _tag: "Failed", code: "ETIMEDOUT" }
            : passingOutcome(host)
        ),
    });
    const report = formatReport("10.42.0.1", checks);
    assert.equal(report.exitCode, 1);
    assert.include(
      report.stdout,
      "  FAIL  github.com:443 (git/clone/API)  ->  ETIMEDOUT"
    );
  })
);

it.effect("a private destination that opens fails the run", () =>
  Effect.gen(function* () {
    const checks = yield* run({
      ...passingProbe,
      tcp: (host) =>
        Effect.succeed(
          host === "169.254.169.254" ? { _tag: "Open" } : passingOutcome(host)
        ),
    });
    const report = formatReport("10.42.0.1", checks);
    assert.equal(report.exitCode, 1);
    assert.include(
      report.stdout,
      "  FAIL  link-local metadata blocked  ->  open"
    );
  })
);

it.effect(
  "the run reports DNS first, the TCP catalogue in order, then HTTPS",
  () =>
    Effect.gen(function* () {
      const checks = yield* run(passingProbe);
      assert.equal(checks[0]?.name, "DNS resolve4 github.com (via kube-dns)");
      assert.equal(checks[1]?.name, "github.com:443 (git/clone/API)");
      assert.equal(checks.at(-1)?.name, "HTTPS GET api.github.com");
    })
);
