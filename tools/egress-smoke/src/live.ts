import dns from "node:dns/promises";
import net from "node:net";

import { Effect } from "effect";

import type { DnsOutcome, HttpsOutcome, TcpOutcome } from "./outcome.ts";
import type { ProbeShape } from "./probe.ts";

const errorCode = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : "error";
  }
  return "error";
};

const errorName = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "name" in error) {
    return typeof error.name === "string" ? error.name : "failed";
  }
  return "failed";
};

// node:net is callback-shaped, and the socket owns its own timer. The
// finalizer destroys the socket on interruption too, so a hung probe cannot
// outlive the check.
const tcp = (
  host: string,
  port: number,
  timeoutMs: number
): Effect.Effect<TcpOutcome> =>
  Effect.callback<TcpOutcome>((resume, signal) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (outcome: TcpOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resume(Effect.succeed(outcome));
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish({ _tag: "Open" }));
    socket.once("timeout", () => finish({ _tag: "Timeout" }));
    socket.once("error", (error) =>
      finish({ _tag: "Failed", code: errorCode(error) })
    );
    signal.addEventListener(
      "abort",
      () => finish({ _tag: "Failed", code: "interrupted" }),
      { once: true }
    );
    return Effect.sync(() => {
      settled = true;
      socket.destroy();
    });
  });

const lookup = (host: string): Effect.Effect<DnsOutcome> =>
  Effect.tryPromise({
    catch: errorCode,
    try: () => dns.resolve4(host),
  }).pipe(
    Effect.match({
      onFailure: (code): DnsOutcome => ({ _tag: "Failed", code }),
      onSuccess: (): DnsOutcome => ({ _tag: "Resolved" }),
    })
  );

// One real HTTPS round-trip exercises DNS, routing and TLS end to end. The
// doubled deadline leaves room for the handshake on top of the connect.
const https = (url: string, timeoutMs: number): Effect.Effect<HttpsOutcome> =>
  Effect.tryPromise({
    catch: errorName,
    try: () => fetch(url, { signal: AbortSignal.timeout(timeoutMs * 2) }),
  }).pipe(
    Effect.match({
      onFailure: (reason): HttpsOutcome => ({ _tag: "Failed", reason }),
      onSuccess: (response): HttpsOutcome => ({
        _tag: "Responded",
        status: response.status,
      }),
    })
  );

export const liveProbe: ProbeShape = { dns: lookup, https, tcp };
