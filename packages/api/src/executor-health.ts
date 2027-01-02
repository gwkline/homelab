import { Schema } from "effect";

export const executorHealthPath = "/api/executor/integrations/health";

export const ExecutorAppState = Schema.Literals([
  "installed",
  "account_linked",
  "expired",
  "health_unknown",
  "stale",
]);
export type ExecutorAppState = typeof ExecutorAppState.Type;

export const ExecutorHealth = Schema.Struct({
  enabled: Schema.Boolean,
  integrations: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      reconnectUrl: Schema.String,
      state: ExecutorAppState,
    })
  ),
  lastSuccessfulCheckAt: Schema.NullOr(Schema.String),
  state: Schema.Literals(["disabled", "ready", "stale", "endpoint_failure"]),
});
export type ExecutorHealth = typeof ExecutorHealth.Type;

const dnsLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const executorHost = new RegExp(`^executor\\.${dnsLabel}\\.ts\\.net$`, "u");
export const executorDashboardHost = (host: string) => executorHost.test(host);

export const executorAppId = /^app_[A-Za-z0-9_-]{1,128}$/u;
export const executorOrgSlug = new RegExp(`^${dnsLabel}$`, "u");

export const safeExecutorReconnect = (value: string) => {
  const url = URL.parse(value);
  if (
    url === null ||
    url.protocol !== "https:" ||
    !executorDashboardHost(url.host) ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    url.search !== "?view=accounts"
  ) {
    return null;
  }
  const [, orgPrefix, org, appPrefix, app, ...rest] = url.pathname.split("/");
  return orgPrefix === "org" &&
    org !== undefined &&
    executorOrgSlug.test(org) &&
    appPrefix === "apps" &&
    app !== undefined &&
    executorAppId.test(app) &&
    rest.length === 0
    ? url.href
    : null;
};
