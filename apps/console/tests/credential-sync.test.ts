import type { DeploymentInventory } from "@homelab/api/workloads";
import { DateTime } from "effect";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vitest";

import {
  controllerSummaryOf,
  credentialIncidentOf,
  credentialSourceState,
  readCredentialSync,
} from "../web/src/credentials/credential-sync.ts";
import { reduceOverviewIncidents } from "../web/src/overview/overview-incidents.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { showIssuesInNav } from "../web/src/shell/workspace-state.ts";
import {
  credentialsReading,
  idleReadings,
} from "./overview-credentials.fixture.ts";

const overview = (credentials: ReturnType<typeof credentialsReading>) =>
  reduceOverviewIncidents({ ...idleReadings, credentials }, null, 0);

it("reports every failing resource as one incident linked to Issues", () => {
  const view = overview(
    credentialsReading({
      failing: 29,
      reasons: [{ count: 29, reason: "SecretSyncedError" }],
    })
  );
  expect(view.incidents).toEqual([
    expect.objectContaining({
      detail:
        "29 of 29 ExternalSecrets failing to sync · Controller readiness unknown",
      href: "/issues?selected=credential-sync",
      lastSeenAt: "2026-01-02T00:00:00.000Z",
      name: "Credential sync failing",
      severity: "warning",
    }),
  ]);
  expect(view.title).toBe("1 item needs attention");
});

it("keeps the incident through partial recovery and clears it on recovery", () => {
  expect(overview(credentialsReading({ failing: 3 })).incidents).toEqual([
    expect.objectContaining({
      detail: expect.stringContaining("3 of 29"),
    }),
  ]);
  expect(overview(credentialsReading()).incidents).toEqual([]);
});

it.each([
  ["reconnecting", "paused"],
  ["permission-denied", "denied"],
] as const)(
  "never treats %s evidence as current or recovered",
  (status, source) => {
    const reading = credentialsReading({ failing: 29, status });
    expect(credentialSourceState(reading)).toBe(source);
    expect(overview(reading).incidents).toEqual([
      expect.objectContaining({
        detail: expect.stringMatching(/^Last known · 29 of 29/u),
        severity: "unknown",
      }),
    ]);
    const empty = overview(credentialsReading({ status }));
    expect(empty.title).toBe("Some status is unknown");
    expect(empty.freshness).toContainEqual(
      expect.objectContaining({ label: "Credential sync", state: source })
    );
  }
);

it.each([null, "2020-01-01T00:00:00.000Z", "not a time"])(
  "does not read live evidence updated at %s as current",
  (lastUpdatedAt) => {
    const { data } = credentialsReading({ lastUpdatedAt });
    if (data === null) {
      expect.unreachable();
    }
    const reading = readCredentialSync(AsyncResult.success(data));
    expect(credentialSourceState(reading)).not.toBe("live");
    expect(overview(reading).title).not.toMatch(/^No /u);
  }
);

it("says it is still waiting for a first credential sync answer", () => {
  const view = overview({ asOf: null, data: null, state: "connecting" });
  expect(view.coverage).toContain("credential sync");
  expect(view.title).toBe("Checking for problems");
});

it("treats a dropped connection as paused", () => {
  const reading = credentialsReading({ failing: 1 }, "down");
  expect(credentialSourceState(reading)).toBe("paused");
  expect(credentialIncidentOf(reading)?.confirmed).toBe(false);
});

it("reports resources without a Ready condition as unknown", () => {
  expect(
    credentialIncidentOf(credentialsReading({ unknown: 29 }))
  ).toMatchObject({
    confirmed: false,
    summary: "29 of 29 ExternalSecrets have no reported status",
    title: "Credential sync status unknown",
  });
});

it("reports controller readiness separately from resource readiness", () => {
  const controller: DeploymentInventory = {
    conditions: [],
    created: "2026-01-01T00:00:00.000Z",
    desiredReplicas: 1,
    generation: 1,
    name: "external-secrets",
    namespace: "external-secrets",
    readyReplicas: 1,
    strategy: "RollingUpdate",
  };
  expect(controllerSummaryOf([controller])).toBe("Controller 1 of 1 ready");
  expect(controllerSummaryOf([])).toBe("Controller not observed");
  expect(controllerSummaryOf(null)).toBe("Controller readiness unknown");
});

it("offers Issues navigation when only credential sync is failing", () => {
  const pods = { asOf: null, data: null, state: "connecting" } as const;
  const route = AppRoute.Overview({});
  expect(showIssuesInNav(route, pods, credentialsReading({ failing: 1 }))).toBe(
    true
  );
  expect(showIssuesInNav(route, pods, credentialsReading())).toBe(false);
});

it("does not read a stream that is reconnecting as current", () => {
  const { data } = credentialsReading({
    failing: 3,
    lastUpdatedAt: DateTime.formatIso(DateTime.nowUnsafe()),
  });
  if (data === null) {
    expect.unreachable();
  }
  const dropped = readCredentialSync(
    AsyncResult.success(data, { waiting: true })
  );
  expect(credentialSourceState(dropped)).toBe("paused");
  expect(credentialIncidentOf(dropped)).toMatchObject({ live: false });
  expect(
    credentialSourceState(readCredentialSync(AsyncResult.success(data)))
  ).toBe("live");
});
