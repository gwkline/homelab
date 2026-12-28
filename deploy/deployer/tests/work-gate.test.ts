import assert from "node:assert/strict";
import { test } from "node:test";

import { DateTime } from "effect";

import { skipPass } from "../src/state.ts";
import type { PassState } from "../src/state.ts";
import { openWindow } from "../src/work-gate.ts";

const now = Date.parse("2026-01-01T09:00:00Z");
const window = {
  expiresAt: "2026-01-01T10:00:00Z",
  id: "approval",
  startsAt: "2026-01-01T09:00:00Z",
};

test("Work approval is valid from the inclusive start to the exclusive end", () => {
  const raw = JSON.stringify(window);
  assert.equal(openWindow(raw, now - 1), undefined);
  assert.equal(openWindow(raw, now)?.id, "approval");
  assert.equal(openWindow(raw, now + 3_599_999)?.id, "approval");
  assert.equal(openWindow(raw, now + 3_600_000), undefined);
});

test("Work approval fails closed for malformed and unbounded windows", () => {
  for (const approval of [
    undefined,
    "{",
    "null",
    "{}",
    JSON.stringify({ ...window, id: "  " }),
    JSON.stringify({
      ...window,
      startsAt: "2026-02-30T09:00:00Z",
      expiresAt: "2026-03-02T10:00:00Z",
    }),
    JSON.stringify({ ...window, startsAt: "2026-01-01T04:00:00-05:00" }),
    JSON.stringify({ ...window, expiresAt: window.startsAt }),
    JSON.stringify({ ...window, expiresAt: "2026-01-01T08:00:00Z" }),
    JSON.stringify({ ...window, expiresAt: "2026-01-01T13:00:00.001Z" }),
    JSON.stringify({ ...window, breakGlass: "true" }),
    JSON.stringify({ ...window, breakGlass: true }),
    JSON.stringify({ ...window, breakGlass: true, reason: " " }),
    JSON.stringify({
      ...window,
      breakGlass: true,
      reason: "incident",
      expiresAt: "2026-01-01T10:00:00.001Z",
    }),
  ]) {
    assert.equal(
      openWindow(approval, now),
      undefined,
      approval ?? "missing approval"
    );
  }
  assert.ok(
    openWindow(
      JSON.stringify({ ...window, breakGlass: true, reason: "incident" }),
      now
    )
  );
});

test("changing or opening a scheduled Work window wakes a settled pass", () => {
  const raw = JSON.stringify(window);
  const previous: PassState = {
    checked: "2026-01-01T08:59:00Z",
    head: "head",
    rollback: "",
    seen: "2026-01-01T08:00:00Z",
    status: "done",
  };
  const current = DateTime.makeUnsafe(now);
  assert.equal(skipPass(previous, "head", "", current), true);
  assert.equal(skipPass(previous, "head", "", current, raw), false);
  assert.equal(
    skipPass({ ...previous, window: raw }, "head", "", current, raw),
    false
  );
  assert.equal(
    skipPass({ ...previous, window: raw }, "head", "", current),
    false
  );
});
