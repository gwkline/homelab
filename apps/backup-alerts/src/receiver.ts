// @effect-diagnostics asyncFunction:off -- Node HTTP adapter and body stream
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  backupEvaluationMinutes,
  backupSchedules,
  photosBackupSchedules,
  staleScheduleForMinutes,
} from "../../../deploy/victoriametrics/backup-schedules.ts";

const outage = "BackupMetricsSourceDown";
const stale = "BackupScheduleStale";
const failed = "LatestBackupJobFailed";
const triageDescriptions = {
  EmailTriageAuth: "Email triage reported an authentication failure.",
  EmailTriageDegraded: "Email triage reported degraded operation.",
  EmailTriageError: "Email triage reported a run error.",
  EmailTriageMonitorUnavailable:
    "Email triage schedule or aggregate monitoring is unavailable.",
  EmailTriageNeverRun: "Email triage has never recorded an attempt.",
  EmailTriageScope: "Email triage could not verify personal-only scope.",
  EmailTriageStale: "Email triage has no recent successful run or attempt.",
};
type TriageCause = keyof typeof triageDescriptions;
const triageCauses = Object.keys(triageDescriptions) as TriageCause[];
const causes = [outage, stale, failed, ...triageCauses] as const;
type Cause = (typeof causes)[number];

const isTriage = (cause: Cause): cause is TriageCause =>
  Object.hasOwn(triageDescriptions, cause);

const staleRecheckMs =
  (staleScheduleForMinutes + 2 * backupEvaluationMinutes) * 60_000;

const knownSchedules = new Set(
  [...backupSchedules, ...photosBackupSchedules].map(
    ([namespace, cronjob]) => `${namespace}/${cronjob}`
  )
);

const descriptions = {
  [failed]:
    "Backup jobs failed since their last success. Inspect the latest Jobs:",
  [outage]:
    "Backup schedule metrics unavailable. Check kube-state-metrics and its scrape.",
  [stale]:
    "Backup schedules missing or overdue. Check CronJob presence and last successful run:",
};

const reportIncident = (
  cause: Cause,
  cleared: ReadonlySet<string>,
  active: readonly string[],
  recovered: boolean
) => {
  if (isTriage(cause)) {
    return recovered
      ? `Email triage alert cleared: ${cause}. Check schedule and monitoring status before assuming recovery.`
      : triageDescriptions[cause];
  }
  if (recovered) {
    return `Backup alert cleared: ${cause} (${[...cleared].toSorted().join(", ")}).`;
  }
  return cause === outage
    ? descriptions[cause]
    : `${descriptions[cause]} ${active.join(", ")}.`;
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

interface Alert {
  readonly cause: Cause;
  readonly key: string;
  readonly ends: number;
}

const decode = (value: unknown): Alert[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const alerts: Alert[] = [];
  for (const entry of value) {
    const alert = record(entry);
    const labels = record(alert?.labels);
    if (!labels || typeof labels.alertname !== "string") {
      return undefined;
    }
    const cause = causes.find((name) => name === labels.alertname);
    if (!cause) {
      continue;
    }
    const schedule =
      typeof labels.namespace === "string" && typeof labels.cronjob === "string"
        ? `${labels.namespace}/${labels.cronjob}`
        : "";
    const triage = isTriage(cause);
    const key = triage ? "agents/email-triage" : schedule;
    if (!triage && cause !== outage && !knownSchedules.has(key)) {
      continue;
    }
    const ends =
      typeof alert?.endsAt === "string" ? Date.parse(alert.endsAt) : Number.NaN;
    if (!Number.isFinite(ends)) {
      return undefined;
    }
    alerts.push({
      cause,
      ends,
      key: cause === outage ? "kube-state-metrics" : key,
    });
  }
  return alerts;
};

interface ReceiverOptions {
  readonly send: ((message: string) => Promise<boolean>) | undefined;
  readonly reminderMs: number;
  readonly now?: () => number;
}

const json = (response: ServerResponse, status: number, body: object) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const readAlerts = async (request: IncomingMessage) => {
  let body = "";
  request.setEncoding("utf-8");
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 65_536) {
      return null;
    }
  }
  return decode(JSON.parse(body));
};

export const createReceiver = ({
  send,
  reminderMs,
  now = Date.now,
}: ReceiverOptions) => {
  const incidents = causes.map((cause) => ({
    active: new Map<string, number>(),
    cause,
    cleared: new Set<string>(),
    delivered: new Set<string>(),
    failed: false,
    lastSent: 0,
  }));
  const deferredStale = new Set<string>();
  let recheckAt: number | undefined;
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  let acceptedAt: string | null = null;
  let busy = false;
  const unhealthy = () =>
    !send || incidents.some((incident) => incident.failed);

  const delivery = () => {
    if (!send) {
      return "disabled";
    }
    if (unhealthy()) {
      return "fail";
    }
    return acceptedAt ? "pass" : "unknown";
  };

  const resolveKey = (incident: (typeof incidents)[number], key: string) => {
    incident.active.delete(key);
    if (incident.delivered.delete(key)) {
      incident.cleared.add(key);
    }
  };

  const updateSource = (alerts: readonly Alert[], time: number) => {
    const source = incidents.find(({ cause }) => cause === outage);
    const sourceWasDown = (source?.active.size ?? 0) > 0;
    for (const { key, ends } of alerts.filter(
      ({ cause }) => cause === outage
    )) {
      if (ends > time) {
        source?.active.set(key, ends);
      } else if (source) {
        resolveKey(source, key);
      }
    }
    const sourceDown = [...(source?.active.values() ?? [])].some(
      (ends) => ends > time
    );
    if (sourceWasDown && source?.active.size === 0) {
      // Stale rules must pass their firing delay again after the source recovers.
      recheckAt = time + staleRecheckMs;
    } else if (sourceDown) {
      recheckAt = undefined;
    }
    return sourceDown;
  };

  const updateSchedules = (
    alerts: readonly Alert[],
    time: number,
    sourceDown: boolean
  ) => {
    for (const { cause, key, ends } of alerts) {
      if (cause === outage) {
        continue;
      }
      const incident = incidents.find((candidate) => candidate.cause === cause);
      if (cause === stale) {
        if (
          ends <= time &&
          (sourceDown || (recheckAt !== undefined && deferredStale.has(key)))
        ) {
          if (incident?.active.has(key)) {
            deferredStale.add(key);
          }
          continue;
        }
        deferredStale.delete(key);
      }
      if (ends > time) {
        incident?.active.set(key, ends);
      } else if (incident) {
        resolveKey(incident, key);
      }
    }
    if (recheckAt !== undefined && time >= recheckAt) {
      const staleIncident = incidents.find(({ cause }) => cause === stale);
      if (staleIncident) {
        for (const key of deferredStale) {
          resolveKey(staleIncident, key);
        }
      }
      deferredStale.clear();
      recheckAt = undefined;
    }
  };

  const reconcile = async (
    alerts: readonly Alert[],
    publish: NonNullable<ReceiverOptions["send"]>
  ) => {
    const time = now();
    const sourceDown = updateSource(alerts, time);
    updateSchedules(alerts, time, sourceDown);
    await Promise.all(
      incidents.map(async (incident) => {
        if (incident.active.size === 0 && incident.cleared.size === 0) {
          incident.failed = false;
          return;
        }
        if (incident.cause === stale && sourceDown) {
          return;
        }
        const keys = [...incident.active]
          .filter(([, ends]) => ends > time)
          .map(([key]) => key)
          .toSorted();
        // An expired lease is not evidence that a backup recovered.
        const recovered =
          incident.active.size === 0 && incident.cleared.size > 0;
        const newKeys = keys.filter((key) => !incident.delivered.has(key));
        const reminderDue = time - incident.lastSent >= reminderMs;
        const toReport = reminderDue ? keys : newKeys;
        if (!recovered && toReport.length === 0) {
          return;
        }
        const message = reportIncident(
          incident.cause,
          incident.cleared,
          toReport,
          recovered
        );
        incident.failed = !(await publish(message).catch(() => false));
        if (!incident.failed) {
          acceptedAt = new Date(now()).toISOString();
          incident.lastSent = time;
          if (recovered) {
            incident.cleared.clear();
          }
          for (const key of toReport) {
            incident.delivered.add(key);
          }
        }
      })
    );
  };

  const runReconcile = async (
    alerts: readonly Alert[],
    publish: NonNullable<ReceiverOptions["send"]>
  ) => {
    busy = true;
    clearTimeout(recheckTimer);
    try {
      await reconcile(alerts, publish);
    } finally {
      busy = false;
      if (deferredStale.size > 0 && recheckAt !== undefined) {
        recheckTimer = setTimeout(
          () => {
            void runReconcile([], publish);
          },
          Math.max(0, recheckAt - now())
        ).unref();
      }
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === "GET" && request.url === "/healthz") {
      const degraded = unhealthy();
      json(response, degraded ? 503 : 200, {
        acceptedAt,
        delivery: delivery(),
      });
      return;
    }
    if (
      request.method !== "POST" ||
      (request.url !== "/api/v2/alerts" && request.url !== "/api/v1/alerts")
    ) {
      json(response, 404, {});
      return;
    }
    const alerts = await readAlerts(request).catch(() => null);
    if (!alerts) {
      json(response, 400, { error: "invalid alert batch" });
      return;
    }
    if (!send || busy) {
      json(response, 503, { error: "delivery unavailable" });
      return;
    }
    if (alerts.length === 0) {
      json(response, unhealthy() ? 503 : 200, {});
      return;
    }
    await runReconcile(alerts, send);
    json(response, unhealthy() ? 503 : 200, {});
  };
  const serve = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      await handle(request, response);
    } catch {
      json(response, 500, {});
    }
  };
  const server = createServer(
    { requestTimeout: 10_000 },
    (request, response) => {
      void serve(request, response);
    }
  );
  return server.once("close", () => {
    clearTimeout(recheckTimer);
  });
};
