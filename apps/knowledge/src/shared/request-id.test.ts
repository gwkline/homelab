import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { requestIdFrom } from "./request-id.ts";

it("a caller request id survives when it is well formed", () => {
  assert.equal(
    requestIdFrom("caller-request-1", () => "minted"),
    "caller-request-1"
  );
  assert.equal(
    requestIdFrom("a.b-c_d1", () => "minted"),
    "a.b-c_d1"
  );
});

it("a malformed caller request id is replaced with a minted one", () => {
  for (const malformed of ["short", "has space", "", "x".repeat(129)]) {
    assert.equal(
      requestIdFrom(malformed, () => "minted"),
      "minted"
    );
  }
  assert.equal(
    requestIdFrom(undefined, () => "minted"),
    "minted"
  );
});

it("the default mint names the id for log correlation", () => {
  assert.match(requestIdFrom("short"), /^req_[0-9a-f-]{36}$/u);
});
