import {
  executorAppId,
  executorDashboardHost,
  executorOrgSlug,
} from "@homelab/api/executor-health";
import type {
  ExecutorAppState,
  ExecutorHealth,
} from "@homelab/api/executor-health";
import { Clock, Effect, Schema, Semaphore, Stream } from "effect";

const appId = Schema.String.check(Schema.isPattern(executorAppId));
const appSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,95}$/u)
);
const accountId = Schema.NonEmptyString;
const Context = Schema.Struct({
  organization: Schema.NonEmptyString,
  role: Schema.Literals(["owner", "admin", "member"]),
  slug: Schema.String.check(Schema.isPattern(executorOrgSlug)),
});
const Apps = Schema.Array(Schema.Struct({ id: appId, slug: appSlug }));
const Links = Schema.Array(Schema.Struct({ account: accountId, app: appId }));
const Check = Schema.Struct({
  app: appId,
  check: Schema.NullOr(
    Schema.Struct({ current: Schema.Boolean, status: Schema.String })
  ),
});
const Inventory = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      health: Schema.optionalKey(Schema.Struct({ apps: Schema.Array(Check) })),
      id: accountId,
    })
  ),
  appLinks: Links,
  apps: Schema.Array(Schema.Struct({ id: appId })),
  links: Links,
});

const decodeContext = Schema.decodeOption(Schema.fromJsonString(Context));
const decodeApps = Schema.decodeEffect(Schema.fromJsonString(Apps));
const decodeInventory = Schema.decodeEffect(Schema.fromJsonString(Inventory));

const bareOrigin = (value: string) => {
  const url = URL.parse(value);
  return url !== null && (value === url.origin || value === `${url.origin}/`)
    ? url
    : null;
};

const maxBodyBytes = 1024 * 1024;
const unavailable = "endpoint_failure" as const;
const readBody = (body: ReadableStream<Uint8Array>) =>
  Stream.fromReadableStream({
    evaluate: () => body,
    onError: () => unavailable,
  }).pipe(
    Stream.runFoldEffect(
      () => ({ bytes: 0, decoder: new TextDecoder(), text: "" }),
      (state, chunk) => {
        const bytes = state.bytes + chunk.byteLength;
        return bytes > maxBodyBytes
          ? Effect.fail(unavailable)
          : Effect.succeed({
              bytes,
              decoder: state.decoder,
              text: state.text + state.decoder.decode(chunk, { stream: true }),
            });
      }
    ),
    Effect.map(({ decoder, text }) => text + decoder.decode())
  );

const appState = (
  app: string,
  health: readonly (readonly (typeof Check.Type)[] | undefined)[]
): ExecutorAppState => {
  if (health.length === 0) {
    return "installed";
  }
  const states = new Set(
    health.map((checks) => {
      const matches = checks?.filter((entry) => entry.app === app);
      const result = matches?.length === 1 ? matches[0]?.check : undefined;
      if (result === null || result === undefined) {
        return "health_unknown";
      }
      if (!result.current) {
        return "stale";
      }
      switch (result.status) {
        case "healthy": {
          return "account_linked";
        }
        case "credentials_rejected": {
          return "expired";
        }
        default: {
          return "health_unknown";
        }
      }
    })
  );
  if (states.has("expired")) {
    return "expired";
  }
  if (states.has("health_unknown")) {
    return "health_unknown";
  }
  return states.has("stale") ? "stale" : "account_linked";
};

const integrationsOf = (
  dashboard: URL,
  slug: string,
  apps: typeof Apps.Type,
  inventory: typeof Inventory.Type
): ExecutorHealth["integrations"] => {
  const accounts = new Map(
    inventory.accounts.map(({ id, health }) => [id, health?.apps])
  );
  const installed = new Set(inventory.apps.map(({ id }) => id));
  const linked = new Map<string, Set<string>>();
  for (const { account, app } of [...inventory.links, ...inventory.appLinks]) {
    const links = linked.get(app) ?? new Set<string>();
    links.add(account);
    linked.set(app, links);
  }
  return apps.map(({ id, slug: app }) => ({
    app,
    reconnectUrl: new URL(`/org/${slug}/apps/${id}?view=accounts`, dashboard)
      .href,
    state: installed.has(id)
      ? appState(
          id,
          [...(linked.get(id) ?? [])].map((key) => accounts.get(key))
        )
      : "health_unknown",
  }));
};

const empty = (enabled: boolean): ExecutorHealth => ({
  enabled,
  integrations: [],
  lastSuccessfulCheckAt: null,
  state: enabled ? "endpoint_failure" : "disabled",
});

interface HealthConfig {
  readonly dashboardUrl: string;
  readonly enabled: boolean;
  readonly org: string;
  readonly tailnetName: string;
  readonly token: string;
  readonly url: string;
}

const settings = (config: HealthConfig) => {
  const origin = bareOrigin(config.url);
  const dashboard = bareOrigin(config.dashboardUrl);
  const { org, token } = config;
  return origin?.origin === "http://executor.agents.svc:8080" &&
    dashboard !== null &&
    dashboard.protocol === "https:" &&
    executorDashboardHost(dashboard.host) &&
    dashboard.host === `executor.${config.tailnetName}` &&
    /^[A-Za-z0-9_-]{1,128}$/u.test(org) &&
    /^[A-Za-z0-9._~+/-]+=*$/u.test(token)
    ? { dashboard, org, origin, token }
    : null;
};

const readResponse = (
  fetcher: typeof fetch,
  origin: URL,
  token: string,
  path: string
) =>
  Effect.tryPromise({
    catch: () => unavailable,
    try: (signal) =>
      fetcher(new URL(path, origin), {
        cache: "no-store",
        credentials: "omit",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
        },
        method: "GET",
        redirect: "manual",
        signal,
      }),
  });

const untrusted = (response: Response) =>
  response.redirected ||
  (response.status >= 300 && response.status < 400) ||
  response.status === 401 ||
  response.status === 403;

export const makeExecutorHealth = (
  config: HealthConfig,
  fetcher: typeof fetch = fetch,
  now = Clock.currentTimeMillis
) =>
  Effect.gen(function* () {
    const opts = settings(config);
    if (!config.enabled || opts === null) {
      return Effect.succeed(empty(config.enabled));
    }
    const { origin, dashboard, org, token } = opts;
    const gate = yield* Semaphore.make(1);
    let previous: ExecutorHealth | undefined;
    const read = Effect.fnUntraced(function* (path: string) {
      const response = yield* readResponse(fetcher, origin, token, path);
      if (response.ok && !response.redirected && response.body !== null) {
        return yield* readBody(response.body);
      }
      if (untrusted(response)) {
        previous = undefined;
      }
      const { body } = response;
      if (body !== null) {
        yield* Effect.tryPromise({
          catch: () => unavailable,
          try: () => body.cancel(),
        }).pipe(Effect.ignore);
      }
      return yield* Effect.fail(unavailable);
    });
    const check = Effect.gen(function* () {
      const context = decodeContext(yield* read("/api/context"));
      if (context._tag === "None" || context.value.organization !== org) {
        previous = undefined;
        return empty(true);
      }
      const prefix = `/api/organizations/${encodeURIComponent(org)}`;
      const apps = yield* decodeApps(yield* read(`${prefix}/apps`));
      const inventory = yield* decodeInventory(
        yield* read(`${prefix}/inventory`)
      );
      const integrations = integrationsOf(
        dashboard,
        context.value.slug,
        apps,
        inventory
      );
      if (
        integrations.some(
          ({ app, reconnectUrl }) =>
            app.includes(token) || reconnectUrl.includes(token)
        )
      ) {
        return empty(true);
      }
      const snapshot: ExecutorHealth = {
        enabled: true,
        integrations,
        lastSuccessfulCheckAt: new Date(yield* now).toISOString(),
        state: "ready",
      };
      previous = snapshot;
      return snapshot;
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed((): ExecutorHealth =>
        previous === undefined ? empty(true) : { ...previous, state: "stale" }
      )
    );
    return gate.withPermit(check);
  });
