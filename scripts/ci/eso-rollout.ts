import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Schema } from "effect";
import { parseAllDocuments } from "yaml";

import { isMain, setExitCode } from "./gate-cli.ts";

const sharedStore = "ClusterSecretStore/onepassword";

const manifestSources: readonly (readonly [string, readonly string[]])[] = [
  [
    "cliproxyapi/base/externalsecret.yaml",
    [
      "agents/cliproxyapi-personal",
      "agents/cliproxyapi-personal-client",
      "agents/cliproxyapi-work",
      "agents/cliproxyapi-work-client",
    ],
  ],
  [
    "console/base/externalsecret.yaml",
    ["agents/console-auth", "agents/console-tool-auth"],
  ],
  [
    "executor/base/backup-secrets.yaml",
    ["agents/executor-backup-b2", "agents/executor-backup-restic"],
  ],
  ["executor/base/oauth-clients.yaml", ["agents/executor-oauth"]],
  ["executor/base/pat.yaml", ["agents/executor-pat"]],
  [
    "github-tokens/base/github-token.yaml",
    ["agents/github-token", "sandbox/github-token"],
  ],
  ["github-tokens/base/secretstore.yaml", [sharedStore]],
  ["github-tokens/base/work-github-token.yaml", ["work/work-github-token"]],
  ["hermes/base/credentials.yaml", ["agents/hermes-openrouter"]],
  [
    "knowledge/base/externalsecret.yaml",
    ["agents/knowledge-api-token", "agents/knowledge-search-token"],
  ],
  [
    "loki/base/backup-secrets.yaml",
    ["agents/loki-backup-b2", "agents/loki-backup-restic"],
  ],
  [
    "nas-backup/base/externalsecret.yaml",
    ["backup/nas-backup-b2", "backup/nas-backup-restic"],
  ],
  [
    "nas-backup/base/pvc-backups.yaml",
    [
      "agents/pvc-backup-b2",
      "agents/pvc-backup-restic",
      "work/work-backup-b2",
      "work/work-backup-restic",
    ],
  ],
  [
    "postgres/base/backup.yaml",
    ["database/pg-offsite-b2", "database/pg-offsite-restic"],
  ],
  ["postgres/base/owner-secrets.yaml", ["database/pg-primary-knowledge-owner"]],
  ["postgres/base/pitr-secrets.yaml", ["database/pg-backup-b2"]],
  ["retained-secrets/base/panel-auth.yaml", ["agents/panel-auth"]],
  ["t3code/base/claude-oauth.yaml", ["agents/claude-oauth"]],
  [
    "t3code-desktop/base/externalsecret.yaml",
    ["agents/t3code-desktop-opencode"],
  ],
  ["tailscale/base/operator-oauth.yaml", ["tailscale/operator-oauth"]],
  [
    "victoriametrics/base/backup-secrets.yaml",
    [
      "agents/victoriametrics-backup-b2",
      "agents/victoriametrics-backup-restic",
    ],
  ],
  ["work-t3code/base/claude-oauth.yaml", ["work/work-claude-oauth"]],
  ["work-t3code/base/depot-token.yaml", ["work/work-depot-token"]],
  [
    "write-like-gavin/base/externalsecret.yaml",
    ["agents/write-like-gavin-token"],
  ],
];

const sources = new Map(
  manifestSources.flatMap(([file, ids]) =>
    ids.map((id): [string, string] => [id, `deploy/${file}`])
  )
);

const renamed = new Map<unknown, string>([
  ["backblaze-b2/appKey", "backblaze-b2/secret_key"],
  ["backblaze-b2/keyID", "backblaze-b2/key_id"],
  ["executor-pat/credential", "executor-pat/token"],
  ["opencode-go/api-key", "opencode-go/token"],
  ["openrouter/OPENROUTER_API_KEY", "openrouter/token"],
  ["restic-nas-password/password", "restic-nas/password"],
]);

export const rolloutSource = (id: string) => sources.get(id);

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

const objectId = (input: unknown) => {
  const object = record(input);
  const meta = record(object?.metadata);
  if (
    object?.apiVersion !== "external-secrets.io/v1" ||
    typeof meta?.name !== "string"
  ) {
    return;
  }
  if (object.kind === "ClusterSecretStore" && meta.namespace === undefined) {
    return `ClusterSecretStore/${meta.name}`;
  }
  if (object.kind === "ExternalSecret" && typeof meta.namespace === "string") {
    return `${meta.namespace}/${meta.name}`;
  }
};

export const selectRolloutCandidate = (
  id: string,
  documents: readonly unknown[]
) => {
  const matches = documents.filter((object) => objectId(object) === id);
  return rolloutSource(id) && matches.length === 1 ? matches[0] : undefined;
};

const defaults = (value: unknown, fallback: Fields) => ({
  ...fallback,
  ...record(value),
});

const externalSpec = (spec: Fields) => {
  const target = defaults(spec.target, {
    creationPolicy: "Owner",
    deletionPolicy: "Retain",
  });
  if (record(target.template)) {
    target.template = defaults(target.template, {
      engineVersion: "v2",
      mergePolicy: "Replace",
    });
  }
  const interval = spec.refreshInterval ?? "1h";
  return {
    ...spec,
    refreshInterval:
      typeof interval === "string"
        ? interval.replace(/^(?<hours>1|24)h0m0s$/u, "$<hours>h")
        : interval,
    refreshPolicy: spec.refreshPolicy ?? "Periodic",
    target,
  };
};

const escapePath = (part: string) =>
  part.replaceAll("~", "~0").replaceAll("/", "~1");

const fieldDiff = (
  before: unknown,
  after: unknown,
  field: string
): readonly string[] => {
  if (isDeepStrictEqual(before, after)) {
    return [];
  }
  if (
    Array.isArray(before) &&
    Array.isArray(after) &&
    before.length === after.length
  ) {
    return before.flatMap((value: unknown, i) =>
      fieldDiff(value, after[i], `${field}/${i}`)
    );
  }
  const left = record(before);
  const right = record(after);
  if (left && right) {
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap(
      (key) => fieldDiff(left[key], right[key], `${field}/${escapePath(key)}`)
    );
  }
  return [field];
};

export const externalSecretSpecDrift = (before: Fields, after: Fields) =>
  fieldDiff(externalSpec(before), externalSpec(after), "/spec");

interface Operation {
  readonly op: "add" | "test";
  readonly path: string;
  readonly value: unknown;
}

const setting = (path: string, value: unknown): Operation => ({
  op: "add",
  path,
  value,
});

const externalUpdates = (
  live: Fields,
  candidate: Fields
): readonly Operation[] => {
  const old = externalSpec(live);
  const next = externalSpec(candidate);
  const updates =
    old.refreshInterval === "1h" && next.refreshInterval === "24h"
      ? [setting("/spec/refreshInterval", "24h")]
      : [];
  const previous: readonly unknown[] = Array.isArray(live.data)
    ? live.data
    : [];
  const wanted: readonly unknown[] = Array.isArray(candidate.data)
    ? candidate.data
    : [];
  for (const [i, entry] of wanted.entries()) {
    const from = record(record(previous[i])?.remoteRef)?.key;
    const to = record(record(entry)?.remoteRef)?.key;
    if (typeof to === "string" && renamed.get(from) === to) {
      updates.push(setting(`/spec/data/${i}/remoteRef/key`, to));
    }
  }
  return updates;
};

const cachePath = "/spec/provider/onepasswordSDK/cache";
const cache = (spec: Fields) =>
  record(record(spec.provider)?.onepasswordSDK)?.cache;

const storeUpdates = (
  live: Fields,
  candidate: Fields
): readonly Operation[] => {
  const previous = cache(live);
  const next = cache(candidate);
  return (previous === undefined ||
    isDeepStrictEqual(previous, { maxSize: 128, ttl: "5m" })) &&
    isDeepStrictEqual(next, { maxSize: 128, ttl: "15m" })
    ? [setting(cachePath, next)]
    : [];
};

type Plan =
  | { readonly patch: readonly Operation[] }
  | { readonly error: string };

export const planEsoRollout = (
  id: string,
  live: unknown,
  candidate: unknown
): Plan => {
  if (
    !rolloutSource(id) ||
    objectId(live) !== id ||
    objectId(candidate) !== id
  ) {
    return {
      error:
        "Object is not allowlisted or the live and Git identities do not match",
    };
  }
  const existing = record(live);
  const before = record(existing?.spec);
  const after = record(record(candidate)?.spec);
  const version = record(existing?.metadata)?.resourceVersion;
  if (
    !before ||
    !after ||
    typeof version !== "string" ||
    version.length === 0
  ) {
    return { error: "Expected live spec and resourceVersion, and a Git spec" };
  }
  const store = id === sharedStore;
  if (
    !store &&
    !isDeepStrictEqual(after.secretStoreRef, {
      kind: "ClusterSecretStore",
      name: "onepassword",
    })
  ) {
    return {
      error: "Git ExternalSecret must reference ClusterSecretStore/onepassword",
    };
  }
  const updates = store
    ? storeUpdates(before, after)
    : externalUpdates(before, after);
  const diff = store
    ? fieldDiff(before, after, "/spec")
    : externalSecretSpecDrift(before, after);
  const blocked = diff.filter(
    (field) =>
      !updates.some(
        ({ path }) =>
          path === field || (path === cachePath && field.startsWith(`${path}/`))
      )
  );
  if (blocked.length > 0) {
    return { error: `Unexpected spec drift: ${blocked.join(", ")}` };
  }
  return {
    patch:
      updates.length > 0
        ? [
            { op: "test", path: "/metadata/resourceVersion", value: version },
            ...updates,
          ]
        : [],
  };
};

class RolloutParseError extends Data.TaggedError("RolloutParseError")<{
  readonly message: string;
}> {}

const patchJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

const parse = (source: string) =>
  Effect.try({
    catch: () =>
      new RolloutParseError({ message: "Could not parse rollout input" }),
    try: () => {
      const documents = parseAllDocuments(source, { version: "1.1" });
      return documents.every(
        (doc) => doc.errors.length === 0 && doc.warnings.length === 0
      )
        ? documents.map((doc): unknown => doc.toJSON())
        : [];
    },
  });

const main = Effect.gen(function* main() {
  const [id, snapshot, ...rest] = process.argv.slice(2);
  const source = id ? rolloutSource(id) : undefined;
  if (!id || !snapshot || rest.length > 0 || !source) {
    yield* Console.error(
      "Usage: node scripts/ci/eso-rollout.ts <allowlisted-id> <live-object.json>"
    );
    return yield* setExitCode(1);
  }
  const fs = yield* FileSystem.FileSystem;
  const live = yield* parse(yield* fs.readFileString(snapshot));
  const docs = yield* parse(
    yield* fs.readFileString(
      nodePath.join(import.meta.dirname, "../..", source)
    )
  );
  const plan = planEsoRollout(
    id,
    live.length === 1 ? live[0] : undefined,
    selectRolloutCandidate(id, docs)
  );
  if ("error" in plan) {
    yield* Console.error(plan.error);
    return yield* setExitCode(1);
  }
  yield* Console.log(yield* Schema.encodeEffect(patchJson)(plan.patch));
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
}
