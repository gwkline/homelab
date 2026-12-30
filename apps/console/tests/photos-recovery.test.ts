import { assert, it } from "vitest";

import { recoveryFrom } from "../server/src/photos-recovery.ts";
import { recoveryFindings } from "../web/src/overview/photos-recovery.ts";

const now = 10_000_000;
const pass = { finished: now - 60, passed: true, point: now - 86_401 };
const failure = { finished: now, passed: false, point: null };
const empty = { last_pass: null, recent: [] };
const drill = { finished: 100, passed: true, point: 1, seconds: 75 };
const local = {
  backup: { last_pass: pass, recent: [failure, pass] },
  drill: { last_pass: drill, recent: [{ ...failure, seconds: 10 }, drill] },
};
const record = {
  format: 1,
  local,
  observed_at: now,
  offsite: { backup: empty, drill: empty },
  private: "hidden",
};

it("keeps older passes separate from failures and measures age from the snapshot", () => {
  const result = recoveryFrom(JSON.stringify(record), now);
  assert.deepEqual(result, {
    local: {
      backupFailed: true,
      drillFailed: true,
      outcomes: [true, false],
      overdue: true,
      point: pass.point,
      retest: true,
      tested: 100,
    },
    observedAt: now,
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
  });
});
it("rejects inconsistent and future reports and expires old observations", () => {
  const raw = JSON.stringify(record);
  assert.deepEqual(recoveryFrom(raw, now + 901), {
    observedAt: now,
    state: "stale",
  });
  assert.deepEqual(recoveryFrom(raw, now - 1), { state: "unknown" });
  for (const recent of [
    [pass, failure],
    [failure],
    [{ ...pass, point: null }],
    [{ ...failure, finished: now + 1 }, pass],
  ]) {
    const backup = { last_pass: pass, recent };
    assert.deepEqual(
      recoveryFrom(
        JSON.stringify({ ...record, local: { ...local, backup } }),
        now
      ),
      { state: "unknown" }
    );
  }
  assert.deepEqual(recoveryFrom(null, now), { state: "unknown" });
  assert.deepEqual(recoveryFrom("{", now), { state: "unknown" });
});

it("raises a finding for each copy with a failed or overdue backup or drill", () => {
  const [finding, ...rest] = recoveryFindings(
    recoveryFrom(JSON.stringify(record), now)
  );
  assert.lengthOf(rest, 0);
  assert.equal(finding?.name, "Local backup");
  assert.equal(finding?.href, "#recovery-heading");
  assert.deepEqual(recoveryFindings({ state: "stale" }), []);
});
