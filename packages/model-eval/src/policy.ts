import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { Effect } from "effect";

import { modelAdapterError } from "./errors.ts";

export type ResolveAddresses = (
  hostname: string
) => Promise<readonly { address: string }[]>;

const systemLookup: ResolveAddresses = (hostname) =>
  lookup(hostname, { all: true });

const unbracket = (hostname: string): string =>
  hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;

const loopback = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) {
    return address.startsWith("127.");
  }
  if (family !== 6 || address.includes("%")) {
    return false;
  }
  const canonical = new URL(`http://[${address}]`).hostname;
  return (
    canonical === "[::1]" ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/u.test(canonical)
  );
};

export const resolveLoopback = (
  baseUrl: string,
  resolve: ResolveAddresses = systemLookup
) =>
  Effect.gen(function* () {
    const url = URL.parse(baseUrl);
    if (
      !url ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return yield* modelAdapterError("policy-denied");
    }
    const hostname = unbracket(url.hostname);
    const addresses =
      isIP(hostname) === 0
        ? yield* Effect.tryPromise({
            catch: () => modelAdapterError("policy-denied"),
            try: () => resolve(hostname),
          })
        : [{ address: hostname }];
    const ips = addresses.map(({ address }) => address);
    if (ips.length === 0 || !ips.every(loopback)) {
      return yield* modelAdapterError("policy-denied");
    }
    return {
      addresses: ips,
      host: url.host,
      hostname,
      port: url.port,
      protocol: url.protocol,
    };
  });
