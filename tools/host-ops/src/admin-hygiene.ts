import { homedir } from "node:os";
import path from "node:path";

import { Effect, FileSystem, Schema } from "effect";
import { parseDocument } from "yaml";

import { hostOpsError } from "./errors.ts";
import type { CliOutcome } from "./errors.ts";
import { HostExec } from "./host-exec.ts";
import { K3S_VERSION } from "./versions.ts";

const usage =
  "usage: admin-hygiene [--kubeconfig <path>] [--context <name>] [--server-version <ver>] [--client-version <ver>] [--json]";

const parseArgs = Effect.fnUntraced(function* (args: readonly string[]) {
  const values = new Map<string, string>();
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === "--json" && !json) {
      json = true;
      continue;
    }
    const value = args[i + 1];
    if (
      (flag !== "--kubeconfig" &&
        flag !== "--context" &&
        flag !== "--server-version" &&
        flag !== "--client-version") ||
      values.has(flag) ||
      !value?.trim() ||
      value.startsWith("--")
    ) {
      return yield* hostOpsError("usage", usage);
    }
    values.set(flag, value);
    i += 1;
  }
  return {
    clientVersion: values.get("--client-version"),
    context: values.get("--context"),
    json,
    kubeconfig:
      values.get("--kubeconfig") ?? path.join(homedir(), "kubeconfig-homelab"),
    serverVersion: values.get("--server-version") ?? K3S_VERSION,
  };
});

const Kubeconfig = Schema.Struct({
  clusters: Schema.optional(
    Schema.Array(
      Schema.Struct({ cluster: Schema.Unknown, name: Schema.NonEmptyString })
    )
  ),
  contexts: Schema.optional(Schema.Unknown),
});

const Contexts = Schema.Array(
  Schema.Struct({
    context: Schema.Struct({ cluster: Schema.NonEmptyString }),
    name: Schema.NonEmptyString,
  })
);

const Cluster = Schema.Struct({
  "certificate-authority": Schema.optional(Schema.String),
  "certificate-authority-data": Schema.optional(Schema.String),
  "insecure-skip-tls-verify": Schema.optional(Schema.Boolean),
});

const JsonReport = Schema.fromJsonString(Schema.Unknown);

const checkTls = Effect.fnUntraced(function* (
  file: string,
  context: string | undefined
) {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError(() =>
        hostOpsError("usage", "could not read the kubeconfig")
      )
    );
  const parsed = yield* Effect.try({
    catch: () =>
      hostOpsError("usage", "invalid kubeconfig YAML or cluster list"),
    try: (): unknown => {
      const doc = parseDocument(source, { prettyErrors: false });
      if (doc.errors.length > 0 || doc.warnings.length > 0) {
        throw new Error("invalid YAML document");
      }
      return doc.toJS();
    },
  });
  const config = yield* Schema.decodeUnknownEffect(Kubeconfig)(parsed).pipe(
    Effect.mapError(() =>
      hostOpsError("usage", "invalid kubeconfig YAML or cluster list")
    )
  );
  const clusters = (config.clusters ?? []).map((entry, index) => ({
    ...entry,
    index: index + 1,
  }));
  let targets = clusters;
  if (context !== undefined) {
    const contexts = yield* Schema.decodeUnknownEffect(Contexts)(
      config.contexts
    ).pipe(
      Effect.mapError(() =>
        hostOpsError("usage", "invalid kubeconfig context list")
      )
    );
    const [selected, duplicate] = contexts.filter(
      (entry) => entry.name === context
    );
    if (!selected || duplicate) {
      return yield* hostOpsError(
        "usage",
        "the requested kubeconfig context is missing or ambiguous"
      );
    }
    targets = clusters.filter(
      (entry) => entry.name === selected.context.cluster
    );
    if (targets.length !== 1) {
      return yield* hostOpsError(
        "usage",
        "the requested kubeconfig context must reference exactly one cluster"
      );
    }
  }
  const problems: string[] = [];
  if (targets.length === 0) {
    problems.push("Kubeconfig has no clusters to check.");
  }
  for (const { cluster, index } of targets) {
    const tls = yield* Schema.decodeUnknownEffect(Cluster)(cluster).pipe(
      Effect.mapError(() =>
        hostOpsError(
          "usage",
          `invalid TLS fields in kubeconfig cluster #${index}`
        )
      )
    );
    if (tls["insecure-skip-tls-verify"]) {
      problems.push(
        `Kubeconfig cluster #${index}: remove insecure-skip-tls-verify after confirming the API endpoint is in the serving certificate SANs.`
      );
    }
    if (
      !tls["certificate-authority-data"]?.trim() &&
      !tls["certificate-authority"]?.trim()
    ) {
      problems.push(
        `Kubeconfig cluster #${index}: configure certificate-authority-data or certificate-authority with the cluster CA.`
      );
    }
  }
  return {
    clustersChecked: targets.length,
    ok: problems.length === 0,
    problems,
  };
});

const ClientVersion = Schema.fromJsonString(
  Schema.Struct({ clientVersion: Schema.Struct({ gitVersion: Schema.String }) })
);

const readClientVersion = Effect.fnUntraced(function* () {
  const exec = yield* HostExec;
  const error = hostOpsError(
    "usage",
    "could not run kubectl version --client; install kubectl or pass --client-version"
  );
  const result = yield* exec
    .run({
      args: ["version", "--client", "-o", "json"],
      command: "kubectl",
      timeoutMs: 5000,
    })
    .pipe(Effect.mapError(() => error));
  if (result.exitCode !== 0) {
    return yield* error;
  }
  const { clientVersion } = yield* Schema.decodeEffect(ClientVersion)(
    result.stdout
  ).pipe(
    Effect.mapError(() =>
      hostOpsError(
        "usage",
        "kubectl did not return a client version; pass --client-version"
      )
    )
  );
  return clientVersion.gitVersion;
});

const parseVersion = (value: string, role: "client" | "server") => {
  const match =
    /^(?<release>v(?<major>\d+)\.(?<minor>\d+)\.\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(
      value
    );
  const release = match?.groups?.release;
  const major = Number(match?.groups?.major);
  const minor = Number(match?.groups?.minor);
  return release && Number.isSafeInteger(major) && Number.isSafeInteger(minor)
    ? Effect.succeed({ major, minor, release })
    : Effect.fail(
        hostOpsError(
          "usage",
          `invalid ${role} version; expected v<major>.<minor>.<patch>`
        )
      );
};

const kubectlDownload = (release: string) => {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  const binary = os === "windows" ? "kubectl.exe" : "kubectl";
  return `https://dl.k8s.io/release/${release}/bin/${os}/${arch}/${binary}`;
};

export const runAdminHygiene = Effect.fnUntraced(function* (
  args: readonly string[]
) {
  const options = yield* parseArgs(args);
  const { serverVersion } = options;
  const server = yield* parseVersion(serverVersion, "server");
  const tls = yield* checkTls(options.kubeconfig, options.context);
  const clientVersion = options.clientVersion ?? (yield* readClientVersion());
  const client = yield* parseVersion(clientVersion, "client");
  const inSkew =
    client.major === server.major && Math.abs(client.minor - server.minor) <= 1;
  const clientIsOlder =
    client.major < server.major ||
    (client.major === server.major && client.minor < server.minor);
  const installMatching = `install matching kubectl from ${kubectlDownload(server.release)}`;
  const version = {
    clientVersion,
    ok: inSkew,
    remediation: inSkew
      ? null
      : `Keep kubectl within one minor version of k3s: ${clientIsOlder ? "run brew upgrade kubernetes-cli or " : ""}${installMatching}`,
    serverVersion,
  };
  const ok = tls.ok && version.ok;
  if (options.json) {
    const report = yield* Schema.encodeEffect(JsonReport)({
      ok,
      tls,
      version,
    }).pipe(
      Effect.mapError(() =>
        hostOpsError("check", "could not encode admin hygiene report")
      )
    );
    return {
      exitCode: ok ? 0 : 1,
      stderr: [],
      stdout: [report],
    } satisfies CliOutcome;
  }
  return {
    exitCode: ok ? 0 : 1,
    stderr: [],
    stdout: [
      ...(tls.ok
        ? [
            `Kubeconfig TLS settings passed for ${tls.clustersChecked} cluster(s).`,
          ]
        : tls.problems),
      `kubectl ${clientVersion} vs k3s ${serverVersion}: ${inSkew ? "supported" : "unsupported"} version skew.`,
      ...(version.remediation ? [version.remediation] : []),
    ],
  } satisfies CliOutcome;
});
