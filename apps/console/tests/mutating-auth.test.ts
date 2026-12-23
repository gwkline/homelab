// SP-21's enforcement: a mutating RPC declared without the caller
// middleware fails this test. The convention is mechanical: a mutation
// takes a payload and answers void — a read answers data. Every
// Rpc.make in the console's server source that matches the mutation
// shape must carry the caller middleware, so a future "SuspendCronJob"
// cannot ship unauthenticated by accident or by omission.
//
// The checker is proven against both fixtures before it is trusted
// against the real source: a mutating declaration with the middleware
// passes, one without fails with its tag named.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { assert, describe } from "vitest";

// One Rpc.make declaration, parsed to the shape the guard cares about:
// its tag, whether it takes a payload, whether it answers void, and
// whether the caller middleware rides it.
const MUTATING = /Rpc\.make\(\s*"(?<tag>[^"]+)"/u;

interface Declaration {
  readonly hasCallerMiddleware: boolean;
  readonly mutating: boolean;
  readonly tag: string;
}

const parseDeclaration = (source: string, from: number): Declaration => {
  const end = source.indexOf(")", from);
  const body = source.slice(from, end === -1 ? undefined : end);
  const tag = MUTATING.exec(body)?.groups?.tag ?? "unknown";
  return {
    hasCallerMiddleware: body.includes("callerMiddleware"),
    mutating: body.includes("payload:") && body.includes("Schema.Void"),
    tag,
  };
};

// Every Rpc.make declaration in a source string.
const declarationsOf = (source: string): readonly Declaration[] => {
  const out: Declaration[] = [];
  for (const match of source.matchAll(/Rpc\.make\(/gu)) {
    out.push(parseDeclaration(source, match.index ?? 0));
  }
  return out;
};

// The guard itself: every mutating declaration must carry the caller
// middleware. Returns the offending tags, empty when the surface is
// honest.
const unguardedMutations = (source: string): readonly string[] =>
  declarationsOf(source)
    .filter((decl) => decl.mutating && !decl.hasCallerMiddleware)
    .map((decl) => decl.tag);

const walkSources = (dir: string): readonly string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSources(file));
    } else if (entry.name.endsWith(".ts")) {
      out.push(readFileSync(file, "utf-8"));
    }
  }
  return out;
};

describe("the mutating-RPC auth guard", () => {
  it("passes a mutating declaration that carries the caller middleware", () => {
    const source = `Rpc.make("SuspendCronJob", {
  payload: { cronjob: Schema.String },
  middleware: [callerMiddleware],
  success: Schema.Void,
})`;
    assert.deepEqual(unguardedMutations(source), []);
  });

  it("fails a mutating declaration without it, naming the tag", () => {
    const source = `Rpc.make("SuspendCronJob", {
  payload: { cronjob: Schema.String },
  success: Schema.Void,
})`;
    assert.deepEqual(unguardedMutations(source), ["SuspendCronJob"]);
  });

  it("leaves reads alone, with or without payloads", () => {
    const source = `Rpc.make("GetMachineLoad", {
  payload: { machine: Schema.String },
  success: MachineLoad,
})`;
    assert.deepEqual(unguardedMutations(source), []);
  });

  it("holds over the console's server source as it stands", () => {
    const sources = walkSources(
      path.join(import.meta.dirname, "../server/src")
    );
    const violations = sources.flatMap(unguardedMutations);
    assert.deepEqual(
      violations,
      [],
      `mutating RPCs declared without the caller middleware: ${violations.join(", ")}`
    );
  });
});
