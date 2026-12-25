import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { requestLogFields } from "./request.ts";

it("the completion log names the request and strips its query", () => {
  const fields = requestLogFields(
    { method: "POST", originalUrl: "/v1/search?q=private-text" },
    { status: 200 },
    "caller-request-1",
    12
  );

  assert.deepEqual(fields, {
    durationMs: 12,
    method: "POST",
    path: "/v1/search",
    requestId: "caller-request-1",
    status: 200,
  });
});
