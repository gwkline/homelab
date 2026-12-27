import { it } from "@effect/vitest";
import { Result } from "effect";
import { assert } from "vitest";

import {
  expiryStatus,
  legInstant,
  preparationDate,
} from "../src/travel-dates.ts";
import { emptyTravel } from "../src/travel-schema.ts";
import type { TravelState } from "../src/travel-schema.ts";
import { applyTravel, evidenceProblem } from "../src/travel.ts";

const attempt = (state: TravelState, command: Record<string, unknown>) =>
  applyTravel(state, {
    expectedRevision: state.revision,
    scope: "manual",
    ...command,
  });
const apply = (state: TravelState, ...commands: Record<string, unknown>[]) => {
  let current = state;
  for (const command of commands) {
    current = Result.getOrThrow(attempt(current, command));
  }
  return current;
};
const refused = (state: TravelState, command: Record<string, unknown>) =>
  Result.match(attempt(state, command), {
    onFailure: (reason) => reason,
    onSuccess: () => "accepted",
  });

// Lands "the previous day" on the calendar: Tokyo evening to Los Angeles noon.
const trip = {
  departure: { local: "2030-03-10T18:00", zone: "Asia/Tokyo" },
  return: { local: "2030-03-10T12:00", zone: "America/Los_Angeles" },
  type: "SetTrip",
};
const planned = apply(
  emptyTravel,
  trip,
  { leadDays: 14, title: "Check passport", type: "AddItem" },
  {
    expiresOn: "2030-09-01",
    group: "Identity",
    ref: "doc:passport-a",
    type: "AddReference",
  }
);
const propose = {
  itemId: "item-1",
  referenceId: "reference-1",
  type: "Propose",
};
const proposed = apply(planned, propose);
const decide = (type: string) => ({ commitmentId: "commitment-1", type });

it("orders legs by instant across time zones and rejects bad wall times", () => {
  assert.strictEqual(planned.trip?.return.local, "2030-03-10T12:00");
  assert.strictEqual(
    refused(emptyTravel, {
      ...trip,
      return: { local: "2030-03-10T00:00", zone: "America/Los_Angeles" },
    }),
    "return-before-departure"
  );
  for (const [local, zone] of [
    ["2030-03-10T02:30", "America/Los_Angeles"],
    ["2030-11-03T01:30", "America/Los_Angeles"],
    ["2030-02-30T10:00", "UTC"],
    ["2030-03-10T10:00", "Mars/Olympus"],
    ["2030-03-10", "UTC"],
  ]) {
    assert.isNull(
      legInstant({ local: local ?? "", zone: zone ?? "" }),
      `${local} ${zone}`
    );
  }
});

it("measures preparation and expiry on travel calendar dates", () => {
  const dates = {
    departure: { local: "2030-03-10T18:00", zone: "Asia/Tokyo" },
    return: { local: "2030-03-20T12:00", zone: "America/Los_Angeles" },
  };
  assert.strictEqual(preparationDate(dates, 14), "2030-02-24");
  assert.strictEqual(
    expiryStatus(dates, "2030-03-09"),
    "expired-before-departure"
  );
  assert.strictEqual(expiryStatus(dates, "2030-03-10"), "expires-during-trip");
  assert.strictEqual(expiryStatus(dates, "2030-03-20"), "expires-during-trip");
  assert.strictEqual(expiryStatus(dates, "2030-03-21"), "valid-through-return");
  assert.strictEqual(expiryStatus(dates, null), "no-expiry");
  assert.strictEqual(expiryStatus(null, "2030-03-21"), "no-trip");
});

it("rescheduling moves pending suggestions, never confirmed deadlines", () => {
  const confirmed = apply(proposed, decide("Accept"), {
    leadDays: 2,
    title: "Pack",
    type: "AddItem",
  });
  const both = apply(confirmed, {
    ...propose,
    itemId: "item-2",
  });
  const moved = apply(both, {
    ...trip,
    departure: { local: "2030-04-10T18:00", zone: "Asia/Tokyo" },
    return: { local: "2030-04-12T12:00", zone: "America/Los_Angeles" },
  });
  assert.deepStrictEqual(
    moved.commitments.map((entry) => entry.dueOn),
    ["2030-02-24", null]
  );
  const accepted = apply(moved, {
    commitmentId: "commitment-2",
    type: "Accept",
  });
  assert.strictEqual(accepted.commitments[1]?.dueOn, "2030-04-08");
});

it("requires explicit acceptance and refuses replay and stale revisions", () => {
  assert.strictEqual(proposed.commitments[0]?.status, "proposed");
  assert.isNull(proposed.commitments[0]?.dueOn);
  assert.strictEqual(
    refused(proposed, {
      ...decide("Accept"),
      expectedRevision: planned.revision,
    }),
    "conflicting-version"
  );
  const accepted = apply(proposed, decide("Accept"));
  assert.strictEqual(refused(accepted, decide("Accept")), "already-decided");
  assert.strictEqual(refused(accepted, decide("Reject")), "already-decided");
  assert.strictEqual(refused(accepted, propose), "duplicate");
  const cancelled = apply(accepted, decide("Cancel"));
  assert.strictEqual(cancelled.commitments[0]?.status, "cancelled");
  assert.strictEqual(refused(cancelled, decide("Accept")), "already-decided");
  const rejected = apply(proposed, decide("Reject"));
  assert.strictEqual(rejected.commitments[0]?.status, "rejected");
  assert.strictEqual(refused(rejected, decide("Accept")), "already-decided");
});

it("refuses missing, revoked, changed and out-of-scope evidence", () => {
  const bare = apply(planned, { ...propose, referenceId: null });
  assert.strictEqual(refused(bare, decide("Accept")), "missing-evidence");
  const revoke = { referenceId: "reference-1", type: "RevokeReference" };
  const revoked = apply(proposed, revoke);
  assert.strictEqual(refused(revoked, decide("Accept")), "revoked-evidence");
  assert.strictEqual(
    refused(apply(planned, revoke), propose),
    "revoked-evidence"
  );
  const revised = apply(proposed, {
    expiresOn: "2031-01-01",
    referenceId: "reference-1",
    type: "ReviseReference",
  });
  assert.strictEqual(refused(revised, decide("Accept")), "changed-evidence");
  assert.strictEqual(
    refused(planned, { ...propose, referenceId: "reference-9" }),
    "out-of-scope"
  );
  const after = apply(proposed, decide("Accept"), revoke);
  const [kept] = after.commitments;
  assert.strictEqual(kept?.status, "accepted");
  assert.strictEqual(kept && evidenceProblem(after, kept), "revoked-evidence");
});

it("keeps the evidence version when the expiry is saved unchanged", () => {
  const saved = apply(proposed, {
    expiresOn: "2030-09-01",
    referenceId: "reference-1",
    type: "ReviseReference",
  });
  assert.deepStrictEqual(saved, proposed);
  apply(saved, decide("Accept"));
});

it("ticks items off without touching commitments", () => {
  const mark = { done: true, itemId: "item-1", type: "MarkItem" };
  const ticked = apply(proposed, mark);
  assert.isTrue(ticked.items[0]?.done);
  assert.deepStrictEqual(ticked.commitments, proposed.commitments);
  assert.strictEqual(
    refused(planned, { ...mark, itemId: "item-9" }),
    "out-of-scope"
  );
});

it("admits only the manual scope and opaque references", () => {
  for (const scope of [undefined, "", "mixed", "legacy", "work"]) {
    assert.strictEqual(
      refused(emptyTravel, { ...trip, scope }),
      "out-of-scope"
    );
  }
  assert.strictEqual(Result.isFailure(applyTravel(emptyTravel, null)), true);
  const add = {
    expiresOn: null,
    group: "Identity",
    ref: "doc:visa",
    type: "AddReference",
  };
  for (const ref of ["https://example.invalid/a", "/tmp/scan.pdf", "a b"]) {
    assert.strictEqual(refused(planned, { ...add, ref }), "invalid");
  }
  assert.strictEqual(refused(planned, { ...add, file: "x" }), "invalid");
  assert.strictEqual(
    refused(planned, { ...add, ref: "doc:passport-a" }),
    "duplicate"
  );
});
