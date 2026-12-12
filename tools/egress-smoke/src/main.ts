#!/usr/bin/env node
import { Effect, Option } from "effect";

import { decodeSettings } from "./config.ts";
import { k3sDefaultGateway, readDefaultGateway } from "./gateway.ts";
import { liveProbe } from "./live.ts";
import { Probe } from "./probe.ts";
import type { Report } from "./report.ts";
import { formatReport } from "./report.ts";
import { runChecks } from "./run.ts";
import { buildTargets } from "./targets.ts";

const program = Effect.gen(function* main() {
  const settings = yield* decodeSettings(process.env);
  const routeGateway = yield* readDefaultGateway("/proc/net/route");
  const gateway = Option.getOrElse(routeGateway, () => k3sDefaultGateway);
  const checks = yield* runChecks(buildTargets(settings, gateway), settings);
  return formatReport(gateway, checks);
}).pipe(Effect.provideService(Probe, liveProbe));

const report = await Effect.runPromise(
  program.pipe(
    Effect.match({
      onFailure: (error): Report => ({
        exitCode: 1,
        stderr: [`[egress-smoke] ${error.message}`],
        stdout: [],
      }),
      onSuccess: (value) => value,
    })
  )
);

for (const line of report.stdout) {
  console.log(line);
}
for (const line of report.stderr) {
  console.error(line);
}
process.exitCode = report.exitCode;
