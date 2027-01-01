import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Headers, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { afterAll, assert } from "vitest";

import {
  operationsFrom,
  operationsResponse,
} from "../server/src/photos-operations.ts";

const now = 10_000;
const unknown = { state: "unknown" };
const preview = { active: 0, failed: 0, observed_at: now, waiting: 0 };
const progress = {
  completed: 5,
  failed: 1,
  observed_at: now,
  status: "running",
  total: 10,
};
const report = (backlog: unknown, importing: unknown) =>
  JSON.stringify({
    format: 1,
    import_progress: importing,
    preview_backlog: backlog,
  });

it("distinguishes observed zero, incomplete import and independently stale sections", () => {
  const raw = report(preview, progress);
  assert.deepEqual(operationsFrom(raw, now + 900), {
    importProgress: {
      completed: 5,
      failed: 1,
      observedAt: now,
      state: "reported",
      status: "running",
      total: 10,
    },
    previewBacklog: {
      active: 0,
      failed: 0,
      observedAt: now,
      state: "reported",
      waiting: 0,
    },
  });
  assert.deepEqual(operationsFrom(raw, now + 901), {
    importProgress: { observedAt: now, state: "stale" },
    previewBacklog: { observedAt: now, state: "stale" },
  });
  assert.deepEqual(
    operationsFrom(report(preview, { ...progress, observed_at: 1 }), now)
      .importProgress,
    { observedAt: 1, state: "stale" }
  );
});

it("rejects invalid envelopes and isolates invalid or absent sections", () => {
  for (const raw of [null, "{", "null", '{"format":2}', '{"format":1}']) {
    assert.deepEqual(operationsFrom(raw, now), {
      importProgress: unknown,
      previewBacklog: unknown,
    });
  }
  for (const backlog of [
    null,
    { ...preview, active: -1 },
    { ...preview, extra: true },
    { ...preview, observed_at: now + 1 },
  ]) {
    const result = operationsFrom(report(backlog, progress), now);
    assert.deepEqual(result.previewBacklog, unknown);
    assert.equal(result.importProgress.state, "reported");
  }
  for (const importing of [
    null,
    { ...progress, completed: -1 },
    { ...progress, completed: 11 },
    { ...progress, observed_at: now + 1 },
    { ...progress, status: "invalid" },
  ]) {
    const result = operationsFrom(report(preview, importing), now);
    assert.deepEqual(result.importProgress, unknown);
    assert.equal(result.previewBacklog.state, "reported");
  }
});

const authDir = mkdtempSync(path.join(tmpdir(), "photos-operations-"));
afterAll(() => rmSync(authDir, { force: true, recursive: true }));
const auth = { authDir, trustTailnetLogin: true };
const empty = { last_pass: null, recent: [] };
const observed = 10;
const pass = { finished: observed, passed: true, point: observed - 1 };
const recoveryReport = JSON.stringify({
  format: 1,
  local: { backup: { last_pass: pass, recent: [pass] }, drill: empty },
  observed_at: observed,
  offsite: { backup: empty, drill: empty },
});

it.effect(
  "only the owner can read private evidence; a passing backup does not verify a restore",
  () =>
    Effect.gen(function* () {
      writeFileSync(
        path.join(authDir, "users"),
        "owner=a@example.invalid\nother=b@example.invalid"
      );
      const headers = (login: string) =>
        Headers.fromInput({
          "sec-fetch-site": "same-origin",
          "tailscale-user-login": login,
        });
      const denied = yield* operationsResponse(
        auth,
        "owner",
        headers("b@example.invalid"),
        Effect.die("unauthorized operations read"),
        Effect.die("unauthorized recovery read")
      );
      assert.equal(denied.status, 403);
      assert.equal(denied.headers["cache-control"], "private, no-store");
      assert.deepEqual(
        yield* Effect.promise(() => HttpServerResponse.toWeb(denied).json()),
        { state: "denied" }
      );
      yield* TestClock.adjust("10 seconds");
      const allowed = yield* operationsResponse(
        auth,
        "owner",
        headers("a@example.invalid"),
        Effect.succeed(null),
        Effect.succeed(recoveryReport)
      );
      assert.equal(allowed.status, 200);
      assert.equal(allowed.headers["cache-control"], "private, no-store");
      assert.deepInclude(
        yield* Effect.promise(() => HttpServerResponse.toWeb(allowed).json()),
        {
          importProgress: unknown,
          previewBacklog: unknown,
          recovery: {
            local: {
              backupFailed: false,
              drillFailed: false,
              outcomes: [true],
              overdue: false,
              point: pass.point,
              retest: false,
              tested: null,
            },
            observedAt: observed,
            offsite: {
              backupFailed: false,
              drillFailed: false,
              outcomes: [],
              overdue: false,
              point: null,
              retest: false,
              tested: null,
            },
            state: "reported",
          },
        }
      );
    }).pipe(Effect.provide(NodeFileSystem.layer))
);
