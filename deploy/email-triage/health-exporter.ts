import { closeSync, constants, openSync, readSync } from "node:fs";
import { createServer } from "node:http";

const outcomes = ["ok", "auth", "scope", "degraded", "error"] as const;
const healthFile = "/aggregate/health.json";
const maxBytes = 1024;

const timestamp = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
    value
  )
    ? Date.parse(value)
    : Number.NaN;

const decode = (source: string) => {
  const value: unknown = JSON.parse(source);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const entry = value as Record<string, unknown>;
  const attempt = timestamp(entry.lastAttemptAt);
  const success =
    entry.lastSuccessAt === null ? 0 : timestamp(entry.lastSuccessAt);
  const outcome = outcomes.find((item) => item === entry.outcome);
  return entry.version === 1 &&
    Object.keys(entry).length === 4 &&
    Number.isFinite(attempt) &&
    Number.isFinite(success) &&
    success >= 0 &&
    attempt > 0 &&
    outcome &&
    (outcome === "ok" ? success >= attempt : success <= attempt)
    ? { attempt, outcome, success }
    : null;
};

const readHealth = () => {
  const fd = openSync(
    healthFile,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const bytes = Buffer.alloc(maxBytes + 1);
    const length = readSync(fd, bytes);
    return bytes.toString("utf-8", 0, length);
  } finally {
    closeSync(fd);
  }
};

export const renderTriageMetrics = (read = readHealth, now = Date.now()) => {
  try {
    const source = read();
    const health =
      Buffer.byteLength(source) <= maxBytes ? decode(source) : null;
    if (health && health.attempt <= now && health.success <= now) {
      return [
        'email_triage_health_state{state="valid"} 1',
        `email_triage_last_attempt_seconds ${health.attempt / 1000}`,
        `email_triage_last_success_seconds ${health.success / 1000}`,
        `email_triage_outcome{outcome="${health.outcome}"} 1`,
        "",
      ].join("\n");
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return 'email_triage_health_state{state="missing"} 1\n';
    }
  }
  return 'email_triage_health_state{state="invalid"} 1\n';
};

if (import.meta.main) {
  createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/metrics") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
    response.end(renderTriageMetrics());
  }).listen(9100, "0.0.0.0");
}
