import { isIPv4 } from "node:net";

import { Console, Effect } from "effect";

import { evaluateTcp } from "./evaluate.ts";
import { liveProbe } from "./live.ts";
import type { TcpTarget } from "./targets.ts";

const connectTimeoutMs = 3000;

const decodeTarget = (name: string): Effect.Effect<TcpTarget, string> => {
  const [host = "", rawPort = "", ...rest] = name.split(":");
  const port = Number(rawPort);
  return isIPv4(host) &&
    /^\d+$/u.test(rawPort) &&
    port >= 1 &&
    port <= 65_535 &&
    rest.length === 0
    ? Effect.succeed({ expect: "closed", host, name, port })
    : Effect.fail(`invalid TCP target: ${name}`);
};

const checkTarget = (target: TcpTarget) =>
  liveProbe
    .tcp(target.host, target.port, connectTimeoutMs)
    .pipe(Effect.map((outcome) => evaluateTcp(target, outcome)));

const canary = Effect.gen(function* canary() {
  const configured = process.env.TARGETS?.trim();
  if (!configured) {
    return yield* Effect.fail("TARGETS must not be empty");
  }
  const targets = yield* Effect.forEach(decodeTarget)(configured.split(/\s+/u));

  // kube-router needs time to install the pod's firewall chain.
  yield* Effect.sleep("5 seconds");
  const checks = yield* Effect.forEach(checkTarget)(targets);
  const reachable = checks
    .filter((check) => !check.pass)
    .map((check) => check.name);
  if (reachable.length > 0) {
    yield* Console.log(
      `egress-canary: reachable under default-deny: ${reachable.join(" ")}`
    );
    return 1;
  }
  yield* Console.log(`egress-canary: blocked ${configured}`);
  return 0;
});

process.exitCode = await Effect.runPromise(
  canary.pipe(
    Effect.catch((error) =>
      Console.error(`egress-canary: ${error}`).pipe(Effect.as(1))
    )
  )
);
