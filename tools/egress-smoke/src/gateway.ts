import { readFile } from "node:fs/promises";

import { Effect, Option } from "effect";

// The k3s default bridge every node has when /proc is unreadable. It is a
// documented fallback target, not a reading promoted into a value: the
// probe only uses it to choose an address to try.
export const k3sDefaultGateway = "10.42.0.1";

const HEX_BYTE = /^[\da-f]{2}$/iu;

const toByte = (value: string): Option.Option<number> => {
  if (!HEX_BYTE.test(value)) {
    return Option.none();
  }
  return Option.some(Number.parseInt(value, 16));
};

// /proc/net/route stores IPv4 addresses little-endian, so the first octet is
// the last byte of the hex field. A field that is not eight hex digits is not
// a gateway this probe can trust, and yields no reading rather than a guess.
export const parseLittleEndianIpv4 = (hex: string): Option.Option<string> => {
  if (hex.length !== 8) {
    return Option.none();
  }
  const octets: number[] = [];
  for (const byte of [
    hex.slice(6, 8),
    hex.slice(4, 6),
    hex.slice(2, 4),
    hex.slice(0, 2),
  ]) {
    const parsed = toByte(byte);
    if (Option.isNone(parsed)) {
      return Option.none();
    }
    octets.push(parsed.value);
  }
  return Option.some(octets.join("."));
};

// The route with destination 00000000 is the default route; its gateway is
// the node-side bridge a pod can always discover.
export const parseDefaultGateway = (routes: string): Option.Option<string> => {
  const lines = routes.trim().split("\n");
  for (const line of lines.slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/u);
    if (
      destination === "00000000" &&
      gateway !== undefined &&
      gateway !== "00000000"
    ) {
      return parseLittleEndianIpv4(gateway);
    }
  }
  return Option.none();
};

// A missing route table is expected outside Linux pods; the caller falls back
// to the k3s bridge the same way the old probe did.
export const readDefaultGateway = (
  path: string
): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({
    catch: () => "unreadable",
    try: () => readFile(path, "utf-8"),
  }).pipe(
    Effect.map(parseDefaultGateway),
    Effect.orElseSucceed(() => Option.none<string>())
  );
