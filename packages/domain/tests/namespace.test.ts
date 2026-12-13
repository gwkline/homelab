import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Namespace } from "../src/namespace.ts";

const decode = Schema.decodeUnknownResult(Namespace);
const encode = Schema.encodeSync(Namespace);

// Projections of namespaces this cluster actually runs, one row per Pod
// Security shape in deploy/namespaces. The timestamps stand in for the
// API's creationTimestamp on those objects.
const agents = {
  created: "2026-11-19T18:24:07Z",
  name: "agents",
  phase: "Active",
  labels: {},
  podSecurity: {
    audit: "restricted",
    enforce: "restricted",
    warn: "restricted",
  },
} as const;

const kubeSystem = {
  created: "2026-10-07T18:18:41Z",
  name: "kube-system",
  phase: "Active",
  labels: {},
  podSecurity: {
    audit: null,
    enforce: "privileged",
    warn: null,
  },
} as const;

const cosignSystem = {
  created: "2026-11-06T09:12:55Z",
  name: "cosign-system",
  phase: "Active",
  labels: {},
  podSecurity: {
    audit: "restricted",
    enforce: "baseline",
    warn: "restricted",
  },
} as const;

const terminating = {
  created: "2026-11-24T07:03:20Z",
  name: "sandbox",
  phase: "Terminating",
  labels: {},
  podSecurity: {
    audit: "restricted",
    enforce: "restricted",
    warn: "restricted",
  },
} as const;

const samples = [agents, kubeSystem, cosignSystem, terminating];

it("decodes the cluster's namespace projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("an absent Pod Security label stays null, never a default level", () => {
  const decoded = Result.getOrThrow(decode(kubeSystem));
  assert.deepEqual(decoded.podSecurity, {
    audit: null,
    enforce: "privileged",
    warn: null,
  });
});

it("a namespace being deleted decodes as Terminating", () => {
  const decoded = Result.getOrThrow(decode(terminating));
  assert.equal(decoded.phase, "Terminating");
});

it("an unknown phase is rejected, never carried as a string", () => {
  const decoded = decode({ ...agents, phase: "Deleting" });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown Pod Security level is rejected", () => {
  for (const podSecurity of [
    { ...agents.podSecurity, enforce: "unrestricted" },
    { ...agents.podSecurity, audit: "" },
    { ...agents.podSecurity, warn: "none" },
  ]) {
    const decoded = decode({ ...agents, podSecurity });
    assert.isTrue(Result.isFailure(decoded), JSON.stringify(podSecurity));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...agents, created: undefined },
    { ...agents, name: undefined },
    { ...agents, phase: undefined },
    { ...agents, podSecurity: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("namespaces round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
