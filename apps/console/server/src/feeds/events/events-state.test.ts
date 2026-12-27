import type { Event } from "@homelab/domain/event";
import { describe, expect, it } from "vitest";

import { foldEvents, projectEvent } from "./events-state.ts";

const event = (patch: Partial<Event> = {}): Event => ({
  count: 2,
  created: "2026-12-01T00:00:00Z",
  firstSeen: "2026-12-01T00:00:00Z",
  involvedObject: { kind: "Pod", name: "api-1", namespace: "apps" },
  lastSeen: "2026-12-01T00:01:00Z",
  message: "private message with a token=should-not-leak",
  name: "api-1.123",
  namespace: "apps",
  reason: "BackOff",
  reportingComponent: "kubelet",
  type: "Warning",
  ...patch,
});

describe("Kubernetes Events fold", () => {
  it("replaces cumulative updates instead of double counting and removes deletions", () => {
    const added = foldEvents(new Map(), { type: "ADDED", value: event() });
    const updated = foldEvents(added, {
      type: "MODIFIED",
      value: event({ count: 4 }),
    });
    expect(updated.get("apps/api-1.123")?.count).toBe(4);
    expect(foldEvents(updated, { type: "DELETED", value: event() }).size).toBe(
      0
    );
  });

  it("replaces the snapshot on reconnect and exposes only a safe projection", () => {
    const stale = foldEvents(new Map(), { type: "ADDED", value: event() });
    const synced = foldEvents(stale, {
      type: "SYNC",
      values: [event({ name: "fresh.2" })],
    });
    expect([...synced.keys()]).toEqual(["apps/fresh.2"]);
    const projected = projectEvent(event());
    expect(projected).toMatchObject({
      count: 2,
      involvedKind: "Pod",
      involvedName: "api-1",
      reason: "BackOff",
      type: "Warning",
    });
    expect(JSON.stringify(projected)).not.toContain("private message");
    expect(JSON.stringify(projected)).not.toContain("token=");
  });

  it("keeps unknown occurrence counts and malformed dates honest", () => {
    const projected = projectEvent(
      event({ count: undefined, firstSeen: "not-a-date", lastSeen: null })
    );
    expect(projected.count).toBeNull();
    expect(projected.firstObservedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(projected.lastObservedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("bounds retained observations while keeping the latest objects", () => {
    const values = Array.from({ length: 1001 }, (_, index) =>
      event({
        created:
          index === 1000 ? "2027-01-01T00:00:00Z" : "2026-12-09T00:00:00Z",
        firstSeen:
          index === 1000 ? "2027-01-01T00:00:00Z" : "2026-12-09T00:00:00Z",
        lastSeen: null,
        name: `event-${index}`,
      })
    );
    const folded = foldEvents(new Map(), { type: "SYNC", values });
    expect(folded.size).toBe(1000);
    expect(folded.has("apps/event-1000")).toBe(true);
  });
});

describe("Kubernetes Event projection", () => {
  it("allows only public fields even when the input carries private details", () => {
    const base = event({
      message: "fixture-private-message",
      reportingComponent: "fixture-private-reporter",
    });
    const input = {
      ...base,
      involvedObject: {
        ...base.involvedObject,
        fieldPath: "fixture-private-field-path",
      },
      metadata: { annotations: { detail: "fixture-private-annotation" } },
      source: { component: "fixture-private-source" },
      sourceUrl: "https://fixture-private.example.invalid/event",
    };
    const projected = projectEvent(input);
    expect(Object.keys(projected).toSorted()).toEqual([
      "count",
      "firstObservedAt",
      "involvedKind",
      "involvedName",
      "involvedNamespace",
      "involvedUid",
      "lastObservedAt",
      "namespace",
      "reason",
      "type",
      "uid",
    ]);
    const serialized = JSON.stringify(projected);
    for (const detail of [
      input.message,
      input.reportingComponent,
      input.involvedObject.fieldPath,
      input.metadata.annotations.detail,
      input.source.component,
      input.sourceUrl,
    ]) {
      expect(serialized).not.toContain(detail);
    }
  });

  it("caps the projected reason at 120 characters", () => {
    const prefix = "A".repeat(120);
    expect(projectEvent(event({ reason: `${prefix}truncated` })).reason).toBe(
      prefix
    );
  });
});
