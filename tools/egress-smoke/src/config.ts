import { Effect, Schema } from "effect";

import type { EgressConfigError } from "./errors.ts";
import { egressConfigError } from "./errors.ts";

// The probe's settings. Defaults are the ones scripts/egress-smoke.mjs
// documents: a four-second probe deadline, the k3s API service VIP, and a
// LAN address that only resolves if the policy is broken.
export interface EgressSettings {
  readonly kubernetesApiHost: string;
  readonly lanHost: string;
  readonly lanPort: number;
  readonly timeoutMs: number;
}

export const egressDefaults: EgressSettings = {
  kubernetesApiHost: "10.43.0.1",
  lanHost: "192.168.1.1",
  lanPort: 443,
  timeoutMs: 4000,
};

const Deadline = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);
const Port = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(65_535)
);

const Env = Schema.Struct({
  EGRESS_SMOKE_LAN_PORT: Port,
  EGRESS_SMOKE_LAN_TARGET: Schema.String,
  EGRESS_SMOKE_TIMEOUT_MS: Deadline,
  KUBERNETES_SERVICE_HOST: Schema.String,
});

// The shell wrapper passes empty variables when it has nothing to say. The
// old probe treated that as "use the default", so the port keeps that
// meaning rather than becoming a zero or NaN deadline.
const valueOr = (value: string | undefined, fallback: string): string =>
  value === undefined || value === "" ? fallback : value;

const withDefaults = (
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> => ({
  EGRESS_SMOKE_LAN_PORT: valueOr(
    env.EGRESS_SMOKE_LAN_PORT,
    String(egressDefaults.lanPort)
  ),
  EGRESS_SMOKE_LAN_TARGET: valueOr(
    env.EGRESS_SMOKE_LAN_TARGET,
    egressDefaults.lanHost
  ),
  EGRESS_SMOKE_TIMEOUT_MS: valueOr(
    env.EGRESS_SMOKE_TIMEOUT_MS,
    String(egressDefaults.timeoutMs)
  ),
  KUBERNETES_SERVICE_HOST: valueOr(
    env.KUBERNETES_SERVICE_HOST,
    egressDefaults.kubernetesApiHost
  ),
});

const decodeEnv = Schema.decodeUnknownEffect(Env);

const toSettings = (decoded: typeof Env.Type): EgressSettings => ({
  kubernetesApiHost: decoded.KUBERNETES_SERVICE_HOST,
  lanHost: decoded.EGRESS_SMOKE_LAN_TARGET,
  lanPort: decoded.EGRESS_SMOKE_LAN_PORT,
  timeoutMs: decoded.EGRESS_SMOKE_TIMEOUT_MS,
});

const toConfigError = (error: Schema.SchemaError): EgressConfigError =>
  egressConfigError("invalid", error.message);

export const decodeSettings = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<EgressSettings, EgressConfigError> =>
  decodeEnv(withDefaults(env)).pipe(
    Effect.map(toSettings),
    Effect.mapError(toConfigError)
  );
