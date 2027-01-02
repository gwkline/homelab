// @effect-diagnostics asyncFunction:off -- loopback HTTP fixtures
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import {
  backupEvaluationMinutes,
  backupSchedules,
  staleScheduleForMinutes,
} from "../../../deploy/victoriametrics/backup-schedules.ts";
import { preflight } from "../src/preflight.ts";
import { createReceiver } from "../src/receiver.ts";
import { createSender, destination } from "../src/transport.ts";

const servers: Server[] = [];
const listen = (server: Server) => {
  servers.push(server);
  const { promise, reject, resolve } = Promise.withResolvers<string>();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") {
      reject(new Error("missing test server address"));
      return;
    }
    resolve(`http://127.0.0.1:${address.port}`);
  });
  return promise;
};
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      server.close(() => {
        resolve(null);
      });
      server.closeAllConnections();
      return promise;
    })
  );
});

const start = Date.parse("2026-01-01T00:00:00Z");
const stale = "BackupScheduleStale";
const failed = "LatestBackupJobFailed";
const missing = "backup/nas-restore-drill";
const failure = "database/pg-backup";
const executor = "agents/executor-backup";

it("reads relative evidence from the invoking directory when npm runs inside the workspace", () => {
  const original = mkdtempSync(path.join(tmpdir(), "backup-preflight-"));
  const workspace = fileURLToPath(new URL("../", import.meta.url));
  try {
    writeFileSync(
      path.join(original, "evidence.json"),
      JSON.stringify({ humanReceiptConfirmed: true })
    );
    const result = spawnSync(
      process.execPath,
      ["src/preflight.ts", "evidence.json"],
      {
        cwd: workspace,
        encoding: "utf-8",
        env: { ...process.env, INIT_CWD: original },
      }
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ humanReceipt: "pass" });
  } finally {
    rmSync(original, { recursive: true });
  }
});

const alert = (
  alertname: string,
  schedule: string,
  expires = start + 3_600_000
) => {
  const [namespace, cronjob] = schedule.split("/");
  return {
    annotations: { summary: "untrusted secret and private-backup-id" },
    endsAt: new Date(expires).toISOString(),
    generatorURL: "https://example.invalid/private-backup-id",
    labels: {
      alertname,
      cronjob,
      namespace,
      severity: "untrusted secret",
      pvc: "private-backup-id",
    },
    startsAt: new Date(start - 60_000).toISOString(),
  };
};
const fixture = async ({ enabled = true, status = 204 } = {}) => {
  const sent: string[] = [];
  let time = start;
  let brokerStatus = status;
  const broker = await listen(
    createServer((request, response) => {
      let content = "";
      request.setEncoding("utf-8");
      request.on("data", (part: string) => {
        content += part;
      });
      request.on("end", () => {
        sent.push(content);
        response.writeHead(brokerStatus).end("private broker response");
      });
    })
  );
  const receiver = await listen(
    createReceiver({
      now: () => time,
      reminderMs: 60_000,
      send: enabled
        ? createSender(new URL(`${broker}/synthetic-topic`), 0)
        : undefined,
    })
  );
  return {
    advance: (ms: number) => {
      time += ms;
    },
    health: () => fetch(`${receiver}/healthz`),
    post: (body: unknown, version = 2) =>
      fetch(`${receiver}/api/v${version}/alerts`, {
        body: JSON.stringify(body),
        method: "POST",
      }),
    receiver,
    sent,
    setBrokerStatus: (value: number) => {
      brokerStatus = value;
    },
  };
};

it.each([
  ["Auth", "Email triage reported an authentication failure."],
  ["Degraded", "Email triage reported degraded operation."],
  ["Error", "Email triage reported a run error."],
  [
    "MonitorUnavailable",
    "Email triage schedule or aggregate monitoring is unavailable.",
  ],
  ["NeverRun", "Email triage has never recorded an attempt."],
  ["Scope", "Email triage could not verify personal-only scope."],
  ["Stale", "Email triage has no recent successful run or attempt."],
])(
  "delivers one sanitized triage %s incident and explicit clearance through the approved receiver",
  async (reason, expected) => {
    const { post, sent } = await fixture();
    const name = `EmailTriage${reason}`;
    expect((await post([alert(name, "private/mailbox")])).ok).toBe(true);
    expect((await post([alert(name, "private/changed")])).ok).toBe(true);
    expect((await post([alert(name, "private/mailbox", start)])).ok).toBe(true);
    expect(sent).toStrictEqual([
      expected,
      `Email triage alert cleared: ${name}. Check schedule and monitoring status before assuming recovery.`,
    ]);
  }
);

it("does not deliver triage alerts when the approved route is disabled", async () => {
  const { post, sent } = await fixture({ enabled: false });
  await post([alert("EmailTriageAuth", "private/mailbox")]);
  expect(sent).toStrictEqual([]);
});

it("relays one sanitized missing-schedule incident when a required schedule disappears", async () => {
  const { post, sent } = await fixture();
  const present = new Set(backupSchedules.map(([ns, name]) => `${ns}/${name}`));
  present.delete(missing);
  const alerts = backupSchedules
    .map(([ns, name]) => `${ns}/${name}`)
    .filter((schedule) => !present.has(schedule))
    .map((schedule) => alert(stale, schedule));
  expect((await post(alerts)).ok).toBe(true);
  expect((await post(alerts, 1)).ok).toBe(true);
  expect(sent).toEqual([
    "Backup schedules missing or overdue. Check CronJob presence and last successful run: backup/nas-restore-drill.",
  ]);
});

it("relays the required executor backup as missing and clears it once it returns", async () => {
  const { post, sent } = await fixture();
  expect(
    preflight({ schedules: { [executor]: "missing" } }).expectedSchedules[
      executor
    ]
  ).toBe("fail");
  const firing = [alert(stale, executor)];
  expect((await post(firing)).ok).toBe(true);
  expect((await post(firing)).ok).toBe(true);
  const recovered = [alert(stale, executor, start)];
  expect((await post(recovered)).ok).toBe(true);
  expect((await post(recovered)).ok).toBe(true);
  expect(
    preflight({ schedules: { [executor]: "active" } }).expectedSchedules[
      executor
    ]
  ).toBe("pass");
  expect(sent).toEqual([
    `Backup schedules missing or overdue. Check CronJob presence and last successful run: ${executor}.`,
    `Backup alert cleared: BackupScheduleStale (${executor}).`,
  ]);
});

it("suppresses executor backup stale notifications during a metrics source outage", async () => {
  const { post, sent } = await fixture();
  expect(
    (await post([alert(stale, executor), alert("BackupMetricsSourceDown", "")]))
      .ok
  ).toBe(true);
  expect((await post([alert(stale, executor)])).ok).toBe(true);
  expect(sent).toEqual([
    "Backup schedule metrics unavailable. Check kube-state-metrics and its scrape.",
  ]);
});

it("relays a failed executor backup and sends one recovery after a successful job", async () => {
  const { post, sent } = await fixture();
  const firing = [alert(failed, executor)];
  expect((await post(firing)).ok).toBe(true);
  expect((await post(firing)).ok).toBe(true);
  const recovered = [alert(failed, executor, start)];
  expect((await post(recovered)).ok).toBe(true);
  expect((await post(recovered)).ok).toBe(true);
  expect(sent).toEqual([
    `Backup jobs failed since their last success. Inspect the latest Jobs: ${executor}.`,
    `Backup alert cleared: LatestBackupJobFailed (${executor}).`,
  ]);
});

it("sends one failure and one explicit recovery; an expired lease alone is not recovery", async () => {
  const { advance, post, sent } = await fixture();
  expect((await post([alert(failed, failure, start + 1000)])).ok).toBe(true);
  advance(1000);
  expect((await post([alert(stale, "unknown/private-backup-id")])).ok).toBe(
    true
  );
  expect(sent).toHaveLength(1);
  const resolved = [alert(failed, failure, start + 1000)];
  expect((await post(resolved)).ok).toBe(true);
  expect((await post(resolved)).ok).toBe(true);
  expect(sent).toEqual([
    "Backup jobs failed since their last success. Inspect the latest Jobs: database/pg-backup.",
    "Backup alert cleared: LatestBackupJobFailed (database/pg-backup).",
  ]);
});

it("groups a source outage without sending a fleet of missing-schedule alerts", async () => {
  const { post, sent } = await fixture();
  expect(
    (await post([alert("BackupMetricsSourceDown", "private/id")])).ok
  ).toBe(true);
  expect((await post([alert(stale, missing), alert(stale, failure)])).ok).toBe(
    true
  );
  expect(sent).toEqual([
    "Backup schedule metrics unavailable. Check kube-state-metrics and its scrape.",
  ]);
});

it("does not clear a known missing schedule when its metrics disappear", async () => {
  const { advance, post, sent } = await fixture();
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  expect((await post([alert("BackupMetricsSourceDown", "")])).ok).toBe(true);
  expect((await post([alert(stale, missing, start)])).ok).toBe(true);
  expect((await post([alert("BackupMetricsSourceDown", "", start)])).ok).toBe(
    true
  );
  expect((await post([alert(stale, missing, start)])).ok).toBe(true);
  advance((staleScheduleForMinutes + 2 * backupEvaluationMinutes) * 60_000 - 1);
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  advance(1);
  expect((await post([alert("BackupMetricsSourceDown", "", start)])).ok).toBe(
    true
  );
  expect(sent).toEqual([
    "Backup schedules missing or overdue. Check CronJob presence and last successful run: backup/nas-restore-drill.",
    "Backup schedule metrics unavailable. Check kube-state-metrics and its scrape.",
    "Backup alert cleared: BackupMetricsSourceDown (kube-state-metrics).",
    "Backup schedules missing or overdue. Check CronJob presence and last successful run: backup/nas-restore-drill.",
  ]);
  expect((await post([alert(stale, missing, start)])).ok).toBe(true);
  expect(sent[4]).toBe(
    "Backup alert cleared: BackupScheduleStale (backup/nas-restore-drill)."
  );
});

it("clears a deferred resolution after metrics return even if vmalert never resends it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { advance, post, sent } = await fixture();
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  expect((await post([alert("BackupMetricsSourceDown", "")])).ok).toBe(true);
  expect((await post([alert(stale, missing, start)])).ok).toBe(true);
  expect((await post([alert("BackupMetricsSourceDown", "", start)])).ok).toBe(
    true
  );
  const waitMs =
    (staleScheduleForMinutes + 2 * backupEvaluationMinutes) * 60_000;
  advance(waitMs - 1);
  await vi.advanceTimersByTimeAsync(waitMs - 1);
  expect(sent).toHaveLength(3);
  advance(1);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() =>
    expect(sent.slice(3)).toEqual([
      "Backup alert cleared: BackupScheduleStale (backup/nas-restore-drill).",
    ])
  );
});

it("groups schedules in the same cause and rate-limits repeat reminders", async () => {
  const { advance, post, sent } = await fixture();
  const alerts = [alert(stale, failure), alert(stale, missing)];
  expect((await post(alerts)).ok).toBe(true);
  advance(59_999);
  expect((await post(alerts)).ok).toBe(true);
  expect(sent).toHaveLength(1);
  advance(1);
  expect((await post(alerts)).ok).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(sent[0]).toContain("backup/nas-restore-drill, database/pg-backup");
});

it("reports only newly affected schedules when vmalert posts each stale rule separately", async () => {
  const { advance, post, sent } = await fixture();
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  expect((await post([alert(stale, failure)])).ok).toBe(true);
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  expect((await post([alert(stale, failure)])).ok).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toContain(missing);
  expect(sent[0]).not.toContain(failure);
  expect(sent[1]).toContain(failure);
  expect(sent[1]).not.toContain(missing);
  advance(60_000);
  expect((await post([alert(stale, failure)])).ok).toBe(true);
  expect(sent[2]).toContain(`${missing}, ${failure}`);
});

it("notifies when a schedule fails again before the rest of its group clears", async () => {
  const { post, sent } = await fixture();
  expect((await post([alert(stale, missing), alert(stale, failure)])).ok).toBe(
    true
  );
  expect((await post([alert(stale, missing, start)])).ok).toBe(true);
  expect(sent).toHaveLength(1);
  expect((await post([alert(stale, missing)])).ok).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain(missing);
  expect(sent[1]).not.toContain(failure);
  expect(
    (await post([alert(stale, missing, start), alert(stale, failure, start)]))
      .ok
  ).toBe(true);
  expect(sent[2]).toBe(
    `Backup alert cleared: BackupScheduleStale (${missing}, ${failure}).`
  );
});

it("retries a failing destination only twice and keeps readiness degraded until acceptance", async () => {
  const { health, post, sent, setBrokerStatus } = await fixture({
    status: 500,
  });
  const alerts = [alert(stale, missing)];
  expect((await health()).status).toBe(200);
  expect((await post(alerts)).status).toBe(503);
  expect(sent).toHaveLength(3);
  const degraded = await health();
  expect(degraded.status).toBe(503);
  await expect(degraded.json()).resolves.toEqual({
    acceptedAt: null,
    delivery: "fail",
  });
  setBrokerStatus(204);
  expect((await post(alerts)).ok).toBe(true);
  expect(sent).toHaveLength(4);
  const recovered = await health();
  expect(recovered.status).toBe(200);
  await expect(recovered.json()).resolves.toEqual({
    acceptedAt: new Date(start).toISOString(),
    delivery: "pass",
  });
});

it("drops a failed first delivery when the unseen incident resolves", async () => {
  const { health, post, sent, setBrokerStatus } = await fixture({
    status: 500,
  });
  expect((await post([alert(stale, missing)])).status).toBe(503);
  expect((await health()).status).toBe(503);
  setBrokerStatus(204);
  expect((await post([alert(stale, missing, start)])).status).toBe(200);
  expect(sent).toHaveLength(3);
  expect((await post([alert(failed, failure)])).status).toBe(200);
  await expect((await health()).json()).resolves.toMatchObject({
    delivery: "pass",
  });
});

it("fails requests and readiness without the destination, without attempting a send", async () => {
  const { health, post, sent } = await fixture({ enabled: false });
  expect((await post([alert(stale, missing)])).status).toBe(503);
  const disabled = await health();
  expect(disabled.status).toBe(503);
  await expect(disabled.json()).resolves.toEqual({
    acceptedAt: null,
    delivery: "disabled",
  });
  expect(sent).toEqual([]);
  expect(destination()).toBeUndefined();
  expect(destination("http://example.invalid/canary")).toBeUndefined();
  expect(destination("https://example.invalid/canary")?.protocol).toBe(
    "https:"
  );
});

it("sends nothing for intentionally inactive pilots, unknown schedules, non-backup alerts, or malformed requests", async () => {
  const { post, sent, receiver } = await fixture();
  const optInFixture = [
    { active: false, schedule: "photos/photos-backup" },
    { active: false, schedule: "photos/photos-restore-drill" },
  ];
  expect(
    (
      await post(
        optInFixture
          .filter(({ active }) => active)
          .map(({ schedule }) => alert(stale, schedule))
      )
    ).ok
  ).toBe(true);
  expect(
    (
      await post([
        alert("WorkSsdHeadroomLow", failure),
        alert(failed, "work/private-backup-id"),
      ])
    ).ok
  ).toBe(true);
  expect(
    (
      await post([
        {
          labels: {
            alertname: stale,
            namespace: "backup",
            cronjob: "nas-restore-drill",
          },
        },
      ])
    ).status
  ).toBe(400);
  expect((await fetch(`${receiver}/other`)).status).toBe(404);
  expect(sent).toEqual([]);
});

it("preflights missing, unknown, and intentionally disabled separately without inferring receipt", () => {
  const configured = {
    evaluator: { args: ["-notifier.url=http://127.0.0.1:9093"], ready: true },
    metrics: { cronjobSamplesFresh: true, sourceUp: true },
    receiver: { acceptedAt: new Date(start).toISOString(), delivery: "pass" },
    route: {
      receiverPresent: true,
      secretKeyRef: { key: "url", name: "grafana-ntfy" },
    },
    rules: {
      configMapPresent: true,
      names: [stale, failed, "BackupMetricsSourceDown"],
    },
    schedules: {
      [failure]: "active",
      [missing]: "missing",
      "photos/photos-backup": "suspended",
    },
  };
  expect(preflight(configured)).toMatchObject({
    destinationAcceptance: "pass",
    expectedSchedules: { [failure]: "pass", [missing]: "fail" },
    freshInput: "pass",
    humanReceipt: "unknown",
    liveEvaluator: "pass",
    notificationRoute: "pass",
    optInSuspendedSchedules: {
      "photos/photos-backup": "disabled",
      "photos/photos-restore-drill": "unknown",
    },
    rulePresence: "pass",
  });
  expect(
    preflight({ ...configured, humanReceiptConfirmed: true }).humanReceipt
  ).toBe("pass");
  expect(
    preflight({ evaluator: { args: ["-notifier.blackhole"], ready: true } })
  ).toMatchObject({
    destinationAcceptance: "disabled",
    freshInput: "unknown",
    humanReceipt: "unknown",
    liveEvaluator: "disabled",
    notificationRoute: "disabled",
    rulePresence: "unknown",
  });
  expect(
    preflight({
      metrics: { sourceUp: false },
      receiver: { acceptedAt: new Date(start).toISOString(), delivery: "fail" },
      rules: { configMapPresent: false },
    })
  ).toMatchObject({
    destinationAcceptance: "fail",
    freshInput: "fail",
    rulePresence: "fail",
  });
});
