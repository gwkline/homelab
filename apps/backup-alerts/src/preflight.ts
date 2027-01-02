import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  backupSchedules,
  photosBackupSchedules,
} from "../../../deploy/victoriametrics/backup-schedules.ts";

type Status = "pass" | "fail" | "unknown" | "disabled";

const check = (value: unknown): Status => {
  if (typeof value !== "boolean") {
    return "unknown";
  }
  return value ? "pass" : "fail";
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const combine = (...statuses: Status[]): Status => {
  if (statuses.includes("fail")) {
    return "fail";
  }
  return statuses.every((status) => status === "pass") ? "pass" : "unknown";
};

const scheduleStatus = (
  state: unknown,
  inactive: "disabled" | "fail"
): Status => {
  if (state === "active") {
    return "pass";
  }
  return state === "missing" || state === "suspended" ? inactive : "unknown";
};

const acceptance = (
  route: Status,
  receiver: Record<string, unknown>
): Status => {
  if (route === "disabled" || receiver.delivery === "disabled") {
    return "disabled";
  }
  if (receiver.delivery === "fail") {
    return "fail";
  }
  const acceptedAt =
    typeof receiver.acceptedAt === "string" &&
    Number.isFinite(Date.parse(receiver.acceptedAt));
  return receiver.delivery === "pass" && acceptedAt ? "pass" : "unknown";
};

const requiredRules = [
  "BackupScheduleStale",
  "LatestBackupJobFailed",
  "BackupMetricsSourceDown",
];

export const preflight = (input: unknown) => {
  const evidence = record(input);
  const schedules = record(evidence.schedules);
  const expectedSchedules = Object.fromEntries(
    backupSchedules.map(([namespace, cronjob]) => {
      const key = `${namespace}/${cronjob}`;
      return [key, scheduleStatus(schedules[key], "fail")];
    })
  );
  const optInSuspendedSchedules = Object.fromEntries(
    [
      ...photosBackupSchedules,
      ["backup", "nas-backup-cleanup"],
      ["database", "pg-backup-cleanup"],
    ].map(([namespace, cronjob]) => {
      const key = `${namespace}/${cronjob}`;
      return [key, scheduleStatus(schedules[key], "disabled")];
    })
  );
  const rules = record(evidence.rules);
  const rulePresence = combine(
    check(rules.configMapPresent),
    Array.isArray(rules.names)
      ? check(
          requiredRules.every((name) =>
            (rules.names as unknown[]).includes(name)
          )
        )
      : "unknown"
  );
  const evaluator = record(evidence.evaluator);
  const args = Array.isArray(evaluator.args) ? evaluator.args : undefined;
  const blackhole = args?.some(
    (arg) => arg === "-notifier.blackhole" || arg === "-notifier.blackhole=true"
  );
  const route = record(evidence.route);
  const ref = record(route.secretKeyRef);
  const liveEvaluator = blackhole
    ? "disabled"
    : combine(check(evaluator.ready), check(args && !blackhole));
  const notificationRoute = blackhole
    ? "disabled"
    : combine(
        check(args?.includes("-notifier.url=http://127.0.0.1:9093")),
        check(route.receiverPresent),
        check(
          route.secretKeyRef === undefined
            ? undefined
            : ref.name === "grafana-ntfy" && ref.key === "url"
        )
      );
  const metrics = record(evidence.metrics);
  const freshInput = combine(
    check(metrics.sourceUp),
    check(metrics.cronjobSamplesFresh)
  );
  const receiver = record(evidence.receiver);
  const destinationAcceptance = acceptance(notificationRoute, receiver);
  return {
    destinationAcceptance,
    expectedSchedules,
    freshInput,
    humanReceipt: check(evidence.humanReceiptConfirmed),
    liveEvaluator,
    notificationRoute,
    optInSuspendedSchedules,
    rulePresence,
  };
};

if (import.meta.main) {
  try {
    const [evidencePath] = process.argv.slice(2);
    const evidence = JSON.parse(
      await readFile(
        evidencePath === undefined
          ? "/dev/stdin"
          : path.resolve(process.env.INIT_CWD ?? process.cwd(), evidencePath),
        "utf-8"
      )
    );
    const result = preflight(evidence);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    const { expectedSchedules, ...checks } = result;
    if (
      [...Object.values(checks), ...Object.values(expectedSchedules)].includes(
        "fail"
      )
    ) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("backup preflight: could not read JSON evidence\n");
    process.exitCode = 2;
  }
}
