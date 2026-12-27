import { createHash } from "node:crypto";
import path from "node:path";

import { Effect, FileSystem, Schema } from "effect";
import { parseDocument } from "yaml";

import { hostOpsError } from "./errors.ts";

const usage =
  "usage: api-endpoint [smoke] --kubeconfig <path> --context <name> --allowlist <path> [--timeout-ms <ms>] [--json]";

interface SmokeOptions {
  readonly kubeconfig: string;
  readonly context: string;
  readonly allowlist: string;
  readonly timeoutMs: number;
  readonly json: boolean;
}

const parseTimeout = (value: string): number | undefined => {
  const milliseconds = Number(value);
  return /^\d+$/u.test(value) &&
    milliseconds > 0 &&
    milliseconds <= 2_147_483_647
    ? milliseconds
    : undefined;
};

export const parseApiEndpointArgs = Effect.fnUntraced(function* (
  args: readonly string[]
) {
  const values = new Map<string, string>();
  let json = false;
  for (let i = args[0] === "smoke" ? 1 : 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === "--json" && !json) {
      json = true;
      continue;
    }
    const value = args[i + 1];
    if (
      (flag !== "--kubeconfig" &&
        flag !== "--context" &&
        flag !== "--allowlist" &&
        flag !== "--timeout-ms") ||
      values.has(flag) ||
      !value?.trim() ||
      value.startsWith("--")
    ) {
      return yield* hostOpsError("usage", usage);
    }
    values.set(flag, value);
    i += 1;
  }
  const kubeconfig = values.get("--kubeconfig");
  const context = values.get("--context");
  const allowlist = values.get("--allowlist");
  const timeoutMs = parseTimeout(values.get("--timeout-ms") ?? "3000");
  if (
    !kubeconfig ||
    !context ||
    !allowlist ||
    context === "default" ||
    timeoutMs === undefined
  ) {
    return yield* hostOpsError("usage", usage);
  }
  return {
    allowlist: path.resolve(allowlist),
    context,
    json,
    kubeconfig: path.resolve(kubeconfig),
    timeoutMs,
  } satisfies SmokeOptions;
});

const Endpoint = Schema.Struct({
  kind: Schema.Literals(["lan-vip", "tailnet-peer"]),
  label: Schema.optional(Schema.String),
  url: Schema.NonEmptyString,
});
export type Endpoint = typeof Endpoint.Type;

const Allowlist = Schema.Struct({
  caSha256: Schema.NonEmptyString,
  clusterIdentity: Schema.NonEmptyString,
  context: Schema.NonEmptyString,
  endpoints: Schema.NonEmptyArray(Endpoint),
});

const Kubeconfig = Schema.Struct({
  clusters: Schema.Array(
    Schema.Struct({ cluster: Schema.Unknown, name: Schema.NonEmptyString })
  ),
  contexts: Schema.Array(
    Schema.Struct({ context: Schema.Unknown, name: Schema.NonEmptyString })
  ),
  users: Schema.Array(
    Schema.Struct({ name: Schema.NonEmptyString, user: Schema.Unknown })
  ),
});

const Context = Schema.Struct({
  cluster: Schema.NonEmptyString,
  extensions: Schema.optional(Schema.Unknown),
  namespace: Schema.optional(Schema.String),
  user: Schema.NonEmptyString,
});

const Cluster = Schema.Struct({
  "certificate-authority": Schema.optional(Schema.NonEmptyString),
  "certificate-authority-data": Schema.optional(Schema.NonEmptyString),
  "disable-compression": Schema.optional(Schema.Boolean),
  extensions: Schema.optional(Schema.Unknown),
  "insecure-skip-tls-verify": Schema.optional(Schema.Literal(false)),
  server: Schema.NonEmptyString,
});

const User = Schema.Struct({
  "client-certificate": Schema.optional(Schema.NonEmptyString),
  "client-certificate-data": Schema.optional(Schema.NonEmptyString),
  "client-key": Schema.optional(Schema.NonEmptyString),
  "client-key-data": Schema.optional(Schema.NonEmptyString),
  extensions: Schema.optional(Schema.Unknown),
  token: Schema.optional(Schema.NonEmptyString),
});

export type Credentials =
  | { readonly token: string }
  | { readonly cert: Uint8Array; readonly key: Uint8Array };

const strict = { onExcessProperty: "error" } as const;

const decode = <A>(read: () => A, message: string) =>
  Effect.try({
    catch: () => hostOpsError("validation", message),
    try: read,
  });

const readYaml = Effect.fnUntraced(function* (file: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* fs
    .readFileString(file)
    .pipe(Effect.mapError(() => hostOpsError("io", `could not read ${name}`)));
  return yield* decode((): unknown => {
    const doc = parseDocument(source, { prettyErrors: false });
    if (doc.errors.length > 0 || doc.warnings.length > 0) {
      throw new Error("invalid input document");
    }
    return doc.toJS();
  }, `invalid ${name} YAML or JSON`);
});

const readMaterial = Effect.fnUntraced(function* (
  kubeconfig: string,
  data: string | undefined,
  file: string | undefined,
  name: string
) {
  if (
    data !== undefined &&
    file === undefined &&
    /^[A-Za-z0-9+/]+={0,2}$/u.test(data) &&
    data.length % 4 === 0
  ) {
    return Buffer.from(data, "base64");
  }
  if (file !== undefined && data === undefined) {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .readFile(path.resolve(path.dirname(kubeconfig), file))
      .pipe(
        Effect.mapError(() => hostOpsError("io", `could not read ${name}`))
      );
  }
  return yield* hostOpsError(
    "validation",
    `expected one file or base64 value for ${name}`
  );
});

const select = Effect.fnUntraced(function* <
  A extends { readonly name: string },
>(records: readonly A[], name: string) {
  const matches = records.filter((record) => record.name === name);
  if (matches.length !== 1 || !matches[0]) {
    return yield* hostOpsError(
      "validation",
      "kubeconfig selection is missing or ambiguous"
    );
  }
  return matches[0];
});

const parseEndpoints = (endpoints: readonly Endpoint[]) =>
  decode(() => {
    const origins = new Set<string>();
    return endpoints.map((endpoint) => {
      if (!/^https:\/\/[^\s/@\\?#]+\/?$/u.test(endpoint.url)) {
        throw new Error("expected HTTPS origin");
      }
      const { origin } = new URL(endpoint.url);
      if (origins.has(origin)) {
        throw new Error("duplicate endpoint");
      }
      origins.add(origin);
      return { ...endpoint, url: origin };
    });
  }, "allowlist endpoints must be distinct HTTPS origins without credentials");

export const loadEndpointInputs = Effect.fnUntraced(function* (
  options: SmokeOptions
) {
  const rawAllowlist = yield* readYaml(options.allowlist, "allowlist");
  const allowlist = yield* decode(
    () => Schema.decodeUnknownSync(Allowlist)(rawAllowlist, strict),
    "invalid endpoint allowlist"
  );
  if (
    allowlist.context !== options.context ||
    !allowlist.clusterIdentity.trim() ||
    !/^[\da-f]{64}$/iu.test(allowlist.caSha256)
  ) {
    return yield* hostOpsError(
      "validation",
      "allowlist must pin the selected homelab context, cluster identity and CA"
    );
  }
  const endpoints = yield* parseEndpoints(allowlist.endpoints);

  const rawConfig = yield* readYaml(options.kubeconfig, "kubeconfig");
  const config = yield* decode(
    () => Schema.decodeUnknownSync(Kubeconfig)(rawConfig),
    "invalid kubeconfig"
  );
  const ctx = yield* select(config.contexts, options.context);
  const context = yield* decode(
    () => Schema.decodeUnknownSync(Context)(ctx.context, strict),
    "invalid kubeconfig context"
  );
  const entry = yield* select(config.clusters, context.cluster);
  const cluster = yield* decode(
    () => Schema.decodeUnknownSync(Cluster)(entry.cluster, strict),
    "unsupported kubeconfig cluster settings (TLS verification and endpoint SAN are required; proxies are not supported)"
  );
  const ca = yield* readMaterial(
    options.kubeconfig,
    cluster["certificate-authority-data"],
    cluster["certificate-authority"],
    "cluster CA"
  );
  if (
    createHash("sha256").update(ca).digest("hex") !==
    allowlist.caSha256.toLowerCase()
  ) {
    return yield* hostOpsError(
      "integrity",
      "kubeconfig CA does not match the allowlist pin"
    );
  }
  const auth = yield* select(config.users, context.user);
  const user = yield* decode(
    () => Schema.decodeUnknownSync(User)(auth.user, strict),
    "kubeconfig user must use static client certificate/key or a static bearer token"
  );
  let credentials: Credentials;
  if (user.token === undefined) {
    const cert = yield* readMaterial(
      options.kubeconfig,
      user["client-certificate-data"],
      user["client-certificate"],
      "client certificate"
    );
    const key = yield* readMaterial(
      options.kubeconfig,
      user["client-key-data"],
      user["client-key"],
      "client key"
    );
    credentials = { cert, key };
  } else {
    if (
      !/^[A-Za-z0-9._~+/-]+=*$/u.test(user.token) ||
      user["client-certificate-data"] !== undefined ||
      user["client-certificate"] !== undefined ||
      user["client-key-data"] !== undefined ||
      user["client-key"] !== undefined
    ) {
      return yield* hostOpsError(
        "validation",
        "invalid or ambiguous static kubeconfig credentials"
      );
    }
    credentials = { token: user.token };
  }
  return {
    ca,
    clusterIdentity: allowlist.clusterIdentity,
    credentials,
    endpoints,
  };
});
