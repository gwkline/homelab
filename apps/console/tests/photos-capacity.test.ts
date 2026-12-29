import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Headers, HttpServerResponse } from "effect/http";
import { afterAll, assert } from "vitest";

import {
  capacityFrom,
  capacityResponse,
  readCapacity,
} from "../server/src/photos-capacity.ts";

const authDir = mkdtempSync(path.join(tmpdir(), "photos-test-"));
afterAll(() => rmSync(authDir, { recursive: true, force: true }));
const auth = { authDir, trustTailnetLogin: true };
const sample = {
  findings: ["ready"],
  format: 1,
  media: { available_bytes: 25, capacity_bytes: 100, private: "hidden" },
  observed_at: 100,
  path: "private",
};
const raw = JSON.stringify(sample);

it("projects only current aggregate measurements", () => {
  assert.deepEqual(capacityFrom(raw, 1000), {
    availableBytes: 25,
    capacityBytes: 100,
    observedAt: 100,
    state: "available",
  });
  assert.deepEqual(capacityFrom(raw, 1001), {
    observedAt: 100,
    state: "stale",
  });
  assert.deepEqual(capacityFrom(raw, 99), { state: "unknown" });
  const low = {
    ...sample,
    media: { available_bytes: 24, capacity_bytes: 100 },
  };
  assert.equal(
    capacityFrom(
      JSON.stringify({ ...low, findings: ["pressure", "root"] }),
      101
    ).state,
    "pressure"
  );
  for (const value of [
    null,
    "{",
    JSON.stringify(low),
    JSON.stringify({ ...sample, media: null }),
    JSON.stringify({ ...sample, findings: ["ready", "unverified"] }),
    JSON.stringify({
      ...sample,
      media: { available_bytes: 101, capacity_bytes: 100 },
    }),
  ]) {
    assert.deepEqual(capacityFrom(value, 101), { state: "unknown" });
  }
});

it.effect("reads only bounded regular files", () =>
  Effect.gen(function* () {
    const file = path.join(authDir, "disk.json");
    assert.isNull(yield* readCapacity(file));
    writeFileSync(file, raw);
    assert.equal(yield* readCapacity(file), raw);
    const link = path.join(authDir, "link");
    symlinkSync(file, link);
    assert.isNull(yield* readCapacity(link));
    assert.isNull(yield* readCapacity(authDir));
    writeFileSync(file, "x".repeat(1025));
    assert.isNull(yield* readCapacity(file));
  })
);

it.effect("only a unique configured owner can trigger a read", () =>
  Effect.gen(function* () {
    const users = path.join(authDir, "users");
    writeFileSync(users, "owner=a@example.invalid\nother=b@example.invalid");
    const headers = {
      "sec-fetch-site": "same-origin",
      "tailscale-user-login": "a@example.invalid",
    };
    const denied = (owner: string, input: Record<string, string>) =>
      capacityResponse(
        auth,
        owner,
        Headers.fromInput(input),
        Effect.die("unauthorized read"),
        Effect.die("unauthorized recovery read")
      );
    for (const check of [
      denied("", headers),
      denied("other", headers),
      denied("owner", {}),
      denied("owner", { ...headers, "sec-fetch-site": "cross-site" }),
      denied("owner", {
        authorization: "Bearer fake",
        "sec-fetch-site": "same-origin",
      }),
    ]) {
      const response = yield* check;
      assert.equal(response.status, 403);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
    const allowed = yield* capacityResponse(
      auth,
      "owner",
      Headers.fromInput(headers),
      Effect.succeed(null),
      Effect.succeed(null)
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers["cache-control"], "private, no-store");
    assert.match(
      yield* Effect.promise(() => HttpServerResponse.toWeb(allowed).text()),
      /^\{"state":"unknown",/u
    );
    writeFileSync(users, "owner=a@example.invalid\nowner=b@example.invalid");
    assert.equal((yield* denied("owner", headers)).status, 403);
  }).pipe(Effect.provide(NodeFileSystem.layer))
);
