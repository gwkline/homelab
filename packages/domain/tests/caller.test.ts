import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Caller } from "../src/caller.ts";

const decode = Schema.decodeUnknownResult(Caller);

it("a bearer-token caller decodes", () => {
  const decoded = decode({ authMethod: "bearer-token", name: "hermes" });
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), {
    authMethod: "bearer-token",
    name: "hermes",
  });
});

it("a tailnet-login caller decodes", () => {
  const decoded = decode({ authMethod: "tailnet-login", name: "Gavin" });
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), {
    authMethod: "tailnet-login",
    name: "Gavin",
  });
});

it("names the label grammar accepts decode, including the 63-character limit", () => {
  const longest = "a".repeat(63);
  for (const name of ["ops.team_1", "A1", longest]) {
    const decoded = decode({ authMethod: "bearer-token", name });
    assert.isTrue(Result.isSuccess(decoded), name);
  }
});

it("a name that cannot ride a Kubernetes label is rejected", () => {
  for (const name of [
    "team/ops",
    "-leading",
    "trailing-",
    "under_score.",
    "a".repeat(64),
    "",
  ]) {
    const decoded = decode({ authMethod: "bearer-token", name });
    assert.isTrue(Result.isFailure(decoded), name);
  }
});

it("an unknown authentication method is rejected", () => {
  const decoded = decode({ authMethod: "password", name: "hermes" });
  assert.isTrue(Result.isFailure(decoded));
});

it("callers round-trip through decode and encode", () => {
  for (const sample of [
    { authMethod: "bearer-token", name: "hermes" },
    { authMethod: "tailnet-login", name: "Gavin" },
  ]) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(Schema.encodeSync(Caller)(decoded), sample);
  }
});
