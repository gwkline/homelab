/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import { it } from "@effect/vitest";
import { Effect, Exit, Option } from "effect";
import { assert } from "vitest";

import {
  parseDefaultGateway,
  parseLittleEndianIpv4,
  readDefaultGateway,
} from "../src/gateway.ts";

const table = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
eth0\t00000000\t0100420A\t0003\t0\t0\t0\t00000000\t0\t0\t0
eth0\t0000FEA9\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
`;

it("reads the default route gateway from the little-endian field", () => {
  assert.deepEqual(parseDefaultGateway(table), Option.some("10.66.0.1"));
});

it("ignores a default route with no gateway", () => {
  const noGateway = `Iface\tDestination\tGateway
eth0\t00000000\t00000000
`;
  assert.deepEqual(parseDefaultGateway(noGateway), Option.none());
});

it("returns no reading when the table is empty", () => {
  assert.deepEqual(parseDefaultGateway(""), Option.none());
});

it("returns no reading for a malformed gateway field", () => {
  assert.deepEqual(parseLittleEndianIpv4("0100420"), Option.none());
  assert.deepEqual(parseLittleEndianIpv4("0100420Z"), Option.none());
  assert.deepEqual(parseDefaultGateway("eth0\t00000000\tZZZZ"), Option.none());
});

it.effect("a missing route table is absent, not a failure", () =>
  Effect.gen(function* () {
    const gateway = yield* readDefaultGateway("/does/not/exist");
    assert.deepEqual(gateway, Option.none());
  })
);

it.effect("an unreadable route table does not fail the effect", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(readDefaultGateway("/does/not/exist"));
    assert.isTrue(Exit.isSuccess(exit));
  })
);
