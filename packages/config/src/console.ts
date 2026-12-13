import { Config, Context, Effect, Layer, Option, Schema } from "effect";
import type { Redacted } from "effect";

import type { Variable } from "./documented.ts";
import { consoleConfigError } from "./errors.ts";
import type { AppConfigError } from "./errors.ts";

// The console's environment, in one place. The keys are the variables the
// server and its boundaries actually read today: the HTTP port and caller
// trust from the server, the in-cluster API endpoint the k8s boundary needs,
// and the VictoriaMetrics address and deadline the metrics boundary needs.
// Only names and defaults live here; no secret value does.
const NAMES = {
  authDir: "CONSOLE_AUTH_DIR",
  kubernetesBase: "CONSOLE_K8S_BASE",
  kubernetesServiceHost: "KUBERNETES_SERVICE_HOST",
  kubernetesServicePort: "KUBERNETES_SERVICE_PORT",
  kubernetesToken: "CONSOLE_K8S_TOKEN",
  kubernetesTokenFile: "K8S_TOKEN_FILE",
  metricsBase: "VICTORIA_METRICS_BASE",
  metricsTimeoutMs: "VICTORIA_METRICS_TIMEOUT_MS",
  port: "CONSOLE_PORT",
  trustTailnetLogin: "CONSOLE_TRUST_TAILNET_LOGIN",
} as const;

export interface ConsoleSettings {
  // Empty means no token file was mounted, which the caller middleware treats
  // as "read-only console" rather than a startup failure.
  readonly authDir: string;
  readonly kubernetesBase: string | null;
  readonly kubernetesServiceHost: string | null;
  readonly kubernetesServicePort: string | null;
  // Secret, so it is wrapped and never logged; null means the override token
  // is not configured and the in-cluster token file is used instead.
  readonly kubernetesToken: Redacted.Redacted<string> | null;
  readonly kubernetesTokenFile: string | null;
  readonly metricsBase: string;
  readonly metricsTimeoutMs: number;
  readonly port: number;
  readonly trustTailnetLogin: boolean;
}

// The values the app runs with when the environment is empty. They are the
// defaults the server and its boundaries already apply, collected here so the
// test layer and the documentation cannot state a different default.
export const consoleDefaults: ConsoleSettings = {
  authDir: "",
  kubernetesBase: null,
  kubernetesServiceHost: null,
  kubernetesServicePort: null,
  kubernetesToken: null,
  kubernetesTokenFile: null,
  metricsBase: "http://victoriametrics.agents.svc.cluster.local:8428",
  metricsTimeoutMs: 5000,
  port: 8788,
  trustTailnetLogin: false,
};

const optionalString = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.getOrNull));

const optionalSecret = (name: string) =>
  Config.Redacted(name).pipe(Config.option, Config.map(Option.getOrNull));

// A deadline or count below one is impossible, not a small value to clamp.
const positiveInt = (name: string) =>
  Config.schema(Schema.Int.check(Schema.isGreaterThan(0)), name);

// One typed definition for the app, decoded by Effect's Config machinery so a
// bad port or non-boolean flag fails at startup instead of becoming a value
// the server has to defend against later.
export const ConsoleConfig: Config.Config<ConsoleSettings> = Config.all({
  authDir: Config.String(NAMES.authDir).pipe(
    Config.withDefault(consoleDefaults.authDir)
  ),
  kubernetesBase: optionalString(NAMES.kubernetesBase),
  kubernetesServiceHost: optionalString(NAMES.kubernetesServiceHost),
  kubernetesServicePort: optionalString(NAMES.kubernetesServicePort),
  kubernetesToken: optionalSecret(NAMES.kubernetesToken),
  kubernetesTokenFile: optionalString(NAMES.kubernetesTokenFile),
  metricsBase: Config.String(NAMES.metricsBase).pipe(
    Config.withDefault(consoleDefaults.metricsBase)
  ),
  metricsTimeoutMs: positiveInt(NAMES.metricsTimeoutMs).pipe(
    Config.withDefault(consoleDefaults.metricsTimeoutMs)
  ),
  port: Config.Port(NAMES.port).pipe(Config.withDefault(consoleDefaults.port)),
  trustTailnetLogin: Config.Boolean(NAMES.trustTailnetLogin).pipe(
    Config.withDefault(consoleDefaults.trustTailnetLogin)
  ),
});

const described = (
  name: string,
  purpose: string,
  extra: Pick<Variable, "required" | "secret"> & {
    readonly fallback: string | null;
  }
): Variable => ({ name, purpose, ...extra });

// Keyed by ConsoleSettings so TypeScript rejects a configuration that adds a
// setting without describing it. The audit test then compares these entries
// with the keys ConsoleConfig really reads.
export const consoleVariables: {
  readonly [K in keyof ConsoleSettings]: Variable;
} = {
  authDir: described(
    NAMES.authDir,
    "Directory holding the caller token files; empty keeps the console read-only.",
    { fallback: consoleDefaults.authDir, required: false, secret: false }
  ),
  kubernetesBase: described(
    NAMES.kubernetesBase,
    "API server base URL for a run outside the cluster; wins over the in-cluster service variables.",
    { fallback: null, required: false, secret: false }
  ),
  kubernetesServiceHost: described(
    NAMES.kubernetesServiceHost,
    "In-cluster API server host injected by Kubernetes under this name.",
    { fallback: null, required: false, secret: false }
  ),
  kubernetesServicePort: described(
    NAMES.kubernetesServicePort,
    "In-cluster API server port injected by Kubernetes under this name.",
    { fallback: null, required: false, secret: false }
  ),
  kubernetesToken: described(
    NAMES.kubernetesToken,
    "Static API token for a run outside the cluster; never logged.",
    { fallback: null, required: false, secret: true }
  ),
  kubernetesTokenFile: described(
    NAMES.kubernetesTokenFile,
    "Path to the projected service-account token re-read on every connection.",
    { fallback: null, required: false, secret: false }
  ),
  metricsBase: described(
    NAMES.metricsBase,
    "VictoriaMetrics base URL; the metrics boundary appends its query path.",
    {
      fallback: consoleDefaults.metricsBase,
      required: false,
      secret: false,
    }
  ),
  metricsTimeoutMs: described(
    NAMES.metricsTimeoutMs,
    "Deadline for one VictoriaMetrics request, in milliseconds.",
    {
      fallback: String(consoleDefaults.metricsTimeoutMs),
      required: false,
      secret: false,
    }
  ),
  port: described(
    NAMES.port,
    "Port the console HTTP server and its probes listen on.",
    { fallback: String(consoleDefaults.port), required: false, secret: false }
  ),
  trustTailnetLogin: described(
    NAMES.trustTailnetLogin,
    "Whether a Tailscale-User-Login header may identify the caller; only true behind the tailnet ingress.",
    {
      fallback: String(consoleDefaults.trustTailnetLogin),
      required: false,
      secret: false,
    }
  ),
};

// The app sees its settings as a service, so tests can swap a complete
// instance without reaching for the environment.
export class ConsoleConfigService extends Context.Service<
  ConsoleConfigService,
  ConsoleSettings
>()("homelab/config/Console") {}

// Live reads the environment through the active ConfigProvider and turns the
// provider/schema split into the two startup kinds the server reports.
export const ConsoleConfigLive: Layer.Layer<
  ConsoleConfigService,
  AppConfigError
> = Layer.effect(
  ConsoleConfigService,
  ConsoleConfig.pipe(Effect.mapError(consoleConfigError))
);

// The test layer starts from the same defaults and only changes what a test
// names, so a missing override can never masquerade as an empty environment.
export const ConsoleConfigTest = (
  overrides: Partial<ConsoleSettings> = {}
): Layer.Layer<ConsoleConfigService> =>
  Layer.succeed(ConsoleConfigService)({
    ...consoleDefaults,
    ...overrides,
  });
