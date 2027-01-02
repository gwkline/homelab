import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop";
const namespace = "hermes-desktop";
const name = "hermes-desktop";
const state = "hermes-desktop-state";
const node = { "kubernetes.io/hostname": "gkline-desktop" };
const label = { app: name };
const image =
  "nousresearch/hermes-agent@sha256:9f8dd7b15c93167a77a9fc0b72eca822d1ff35c322f5cdd0381c3bb18ca3d312";

interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec?: Record<string, unknown>;
}

const render = (directory: string) =>
  parseAllDocuments(
    execFileSync("kubectl", ["kustomize", directory], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
    })
  ).map((document) => {
    expect(document.errors).toStrictEqual([]);
    return document.toJS() as Resource;
  });

let resources: readonly Resource[];

beforeAll(() => {
  resources = render(trial);
});

const resource = (kind: string, resourceName: string) => {
  const match = resources.find(
    (entry) => entry.kind === kind && entry.metadata.name === resourceName
  );
  if (!match) {
    throw new Error(`Missing ${kind}/${resourceName} from the desktop trial`);
  }
  return match;
};

interface InitTemplate {
  readonly spec: {
    readonly initContainers: readonly [
      {
        readonly args: readonly [string];
        readonly env: readonly {
          readonly name: string;
          readonly valueFrom?: {
            readonly secretKeyRef: {
              readonly key: string;
              readonly name: string;
            };
          };
        }[];
      },
    ];
  };
}

it("stops before bootstrap on an absent or substitute mount", () => {
  const deployment = resource("Deployment", name);
  const template = deployment.spec?.template as InitTemplate | undefined;
  if (!template) {
    throw new Error("Missing desktop pod template");
  }
  const [{ args, env }] = template.spec.initContainers;
  expect(env).toHaveLength(15);
  for (const profile of ["default", "homelab"]) {
    for (const key of [
      "DISCORD_BOT_TOKEN",
      "DISCORD_ALLOWED_USERS",
      ...(profile === "default" ? ["DISCORD_HOME_CHANNEL"] : []),
      "OPENCODE_GO_API_KEY",
    ]) {
      expect(env).toContainEqual({
        name: `${profile.toUpperCase()}_${key}`,
        valueFrom: {
          secretKeyRef: {
            key,
            name:
              key === "OPENCODE_GO_API_KEY"
                ? "hermes-opencode-go"
                : `hermes-discord-${profile}`,
            optional: false,
          },
        },
      });
    }
  }
  expect(env.filter((entry) => entry.name.includes("PHOTON"))).toStrictEqual([
    { name: "PHOTON_PROFILE", value: "default" },
    ...[
      "PHOTON_PROJECT_ID",
      "PHOTON_PROJECT_SECRET",
      "PHOTON_ALLOWED_USERS",
      "PHOTON_HOME_CHANNEL",
    ].map((key) => ({
      name: `DEFAULT_${key}`,
      valueFrom: {
        secretKeyRef: { key, name: "hermes-photon", optional: false },
      },
    })),
  ]);
  for (const binding of env.filter(
    ({ name: key }) => key !== "PHOTON_PROFILE"
  )) {
    const secretKeyRef = binding.valueFrom?.secretKeyRef;
    if (!secretKeyRef) {
      throw new Error(`Missing Secret reference for ${binding.name}`);
    }
    if (secretKeyRef.name === "hermes-console-api") {
      expect(secretKeyRef).toMatchObject({ key: "token", optional: true });
      expect(
        resources.some(
          (entry) =>
            entry.kind === "ExternalSecret" &&
            entry.metadata.name === secretKeyRef.name
        )
      ).toBe(false);
      continue;
    }
    expect(resource("ExternalSecret", secretKeyRef.name).spec).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({ secretKey: secretKeyRef.key }),
      ]),
    });
  }
  const dir = mkdtempSync(path.join(tmpdir(), "hermes-mount-"));
  const guard = args[0]
    .replaceAll("/volume", "./volume")
    .replace("python /bootstrap/check-rehearsal.py", "true")
    .replace(
      "exec python /bootstrap/profile-env.py /profile-env",
      "echo bootstrap"
    );
  const run = () =>
    spawnSync("sh", ["-ec", guard], { cwd: dir, encoding: "utf-8" });
  const marker = path.join(dir, "volume/.hermes-state");
  const profiles = path.join(dir, "volume/state/profiles/homelab");
  try {
    mkdirSync(profiles, { recursive: true });
    writeFileSync(path.join(dir, "volume/state/config.yaml"), "{}");
    writeFileSync(path.join(profiles, "config.yaml"), "{}");
    expect(run()).toMatchObject({ status: 1, stdout: "" });
    writeFileSync(marker, "wrong-disk\n");
    expect(run()).toMatchObject({ status: 1, stdout: "" });
    writeFileSync(marker, "hermes-desktop\n");
    expect(run()).toMatchObject({ status: 0, stdout: "bootstrap\n" });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("prebinds retained filesystem storage to the restricted desktop namespace and node", () => {
  expect(resource("Namespace", namespace)).toMatchObject({
    metadata: {
      labels: { "pod-security.kubernetes.io/enforce": "restricted" },
    },
  });
  expect(resource("PersistentVolume", state).spec).toMatchObject({
    claimRef: { name: state, namespace },
    local: { path: "/mnt/hermes-state" },
    nodeAffinity: {
      required: {
        nodeSelectorTerms: [
          {
            matchExpressions: [
              {
                key: "kubernetes.io/hostname",
                operator: "In",
                values: ["gkline-desktop"],
              },
            ],
          },
        ],
      },
    },
    persistentVolumeReclaimPolicy: "Retain",
    storageClassName: "",
  });
  expect(resource("PersistentVolumeClaim", state)).toMatchObject({
    metadata: { namespace },
    spec: { storageClassName: "", volumeName: state },
  });
});

it("renders one pinned gateway, guarded storage, probes and a required Webapp credential", () => {
  const budget = { cpu: "2", memory: "4Gi" };
  const config = resources.find((entry) => entry.kind === "ConfigMap");
  expect(config?.metadata.name).toMatch(
    /^hermes-desktop-bootstrap-[a-z0-9]+$/u
  );
  expect(resource("Deployment", name)).toMatchObject({
    metadata: { namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: label },
      strategy: { type: "Recreate" },
      template: {
        metadata: { labels: label },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              args: [
                expect.stringContaining(
                  "exec hermes --profile default gateway run"
                ),
              ],
              env: expect.arrayContaining([
                {
                  name: "HERMES_DASHBOARD_SESSION_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      key: "HERMES_DASHBOARD_SESSION_TOKEN",
                      name: "hermes-webapp",
                    },
                  },
                },
                ...["USERNAME", "PASSWORD_HASH", "SECRET"].map((key) => ({
                  name: `HERMES_DASHBOARD_BASIC_AUTH_${key}`,
                  valueFrom: {
                    secretKeyRef: {
                      key: `HERMES_DASHBOARD_BASIC_AUTH_${key}`,
                      name: "hermes-browser-auth",
                    },
                  },
                })),
              ]),
              image,
              livenessProbe: {
                httpGet: { path: "/api/status", port: "webapp" },
              },
              readinessProbe: {
                exec: { command: ["python", "/bootstrap/check-ready.py"] },
              },
              resources: { limits: budget, requests: budget },
              volumeMounts: expect.arrayContaining([
                { mountPath: "/opt/data", name: "state", subPath: "state" },
                {
                  mountPath: "/opt/data/.env",
                  name: "profile-env",
                  readOnly: true,
                  subPath: "default",
                },
                {
                  mountPath: "/opt/data/profiles/homelab/.env",
                  name: "profile-env",
                  readOnly: true,
                  subPath: "homelab",
                },
              ]),
            },
          ],
          initContainers: [
            {
              args: [expect.stringContaining("cat /volume/.hermes-state")],
              image,
              volumeMounts: expect.arrayContaining([
                { mountPath: "/volume", name: "state", readOnly: true },
              ]),
            },
          ],
          nodeSelector: node,
          volumes: expect.arrayContaining([
            { configMap: { name: config?.metadata.name }, name: "bootstrap" },
            {
              emptyDir: { medium: "Memory", sizeLimit: "1Mi" },
              name: "profile-env",
            },
            { name: "state", persistentVolumeClaim: { claimName: state } },
          ]),
        },
      },
    },
  });
});

it("keeps TLS, DNS and API access scoped without a broad ingress or egress rule", () => {
  const web = "hermes-desktop-webapp";
  for (const [service, port] of [
    [web, 9120],
    ["hermes-desktop-api", 8642],
  ] as const) {
    expect(resource("Service", service)).toMatchObject({
      metadata: { namespace },
      spec: { ports: [{ port }], selector: label, type: "ClusterIP" },
    });
  }
  const ingress = resource("Ingress", name);
  expect(ingress).toMatchObject({
    metadata: {
      annotations: {
        "tailscale.com/proxy-group": "homelab-ingress",
        "tailscale.com/tags": "tag:k8s-operator",
      },
      namespace,
    },
    spec: {
      defaultBackend: { service: { name: web, port: { number: 9120 } } },
      ingressClassName: "tailscale",
      tls: [{ hosts: [name] }],
    },
  });
  expect(JSON.stringify(ingress)).not.toMatch(
    /\.ts\.net|tailscale\.com\/funnel/u
  );
  expect(resource("NetworkPolicy", "default-deny")).toMatchObject({
    metadata: { namespace },
  });
  expect(resource("NetworkPolicy", "default-deny").spec).toStrictEqual({
    podSelector: {},
    policyTypes: ["Ingress", "Egress"],
  });
  const ns = (value: string) => ({
    matchLabels: { "kubernetes.io/metadata.name": value },
  });
  expect(
    resource("NetworkPolicy", "hermes-desktop-gateway").spec
  ).toStrictEqual({
    egress: [
      {
        ports: [
          { port: 53, protocol: "UDP" },
          { port: 53, protocol: "TCP" },
        ],
        to: [
          {
            namespaceSelector: ns("kube-system"),
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
      },
      {
        ports: [{ port: 443, protocol: "TCP" }],
        to: [
          {
            ipBlock: {
              cidr: "0.0.0.0/0",
              except: [
                "10.0.0.0/8",
                "127.0.0.0/8",
                "172.16.0.0/12",
                "192.168.0.0/16",
                "169.254.0.0/16",
                "100.64.0.0/10",
              ],
            },
          },
        ],
      },
    ],
    ingress: [
      {
        from: [
          {
            namespaceSelector: ns("tailscale"),
            podSelector: {
              matchLabels: {
                "tailscale.com/parent-resource": "homelab-ingress",
                "tailscale.com/parent-resource-type": "proxygroup",
              },
            },
          },
        ],
        ports: [{ port: 9120, protocol: "TCP" }],
      },
      {
        from: [
          {
            namespaceSelector: ns("agents"),
            podSelector: { matchLabels: { app: "console-actions" } },
          },
        ],
        ports: [{ port: 8642, protocol: "TCP" }],
      },
    ],
    podSelector: { matchLabels: label },
    policyTypes: ["Ingress", "Egress"],
  });
});

it("does not include the desktop namespace or workload in the active home render or deployer targets", () => {
  expect(Object.keys(deployerTargets)).not.toContain(trial);
  expect(
    render("clusters/home").filter(
      ({ metadata }) =>
        metadata.name === name || metadata.namespace === namespace
    )
  ).toStrictEqual([]);
});

it("does not publish the Photon sidecar port in the trial", () => {
  for (const { kind, spec } of resources) {
    if (["Deployment", "Service", "Ingress", "NetworkPolicy"].includes(kind)) {
      expect(JSON.stringify(spec)).not.toMatch(/\b8789\b/u);
    }
  }
  expect(JSON.stringify(resource("Deployment", name))).not.toMatch(
    /"hostNetwork":true/u
  );
});

const discord = {
  DEFAULT_DISCORD_ALLOWED_USERS: "123",
  DEFAULT_DISCORD_BOT_TOKEN: "fixture-first",
  DEFAULT_DISCORD_HOME_CHANNEL: "456",
  HOMELAB_DISCORD_ALLOWED_USERS: "789",
  HOMELAB_DISCORD_BOT_TOKEN: "fixture-second",
};
const photonCredentials = {
  DEFAULT_PHOTON_PROJECT_ID: "fixture-photon",
  DEFAULT_PHOTON_PROJECT_SECRET: "fixture-photon-secret",
};
const photonAllowlist = {
  DEFAULT_PHOTON_ALLOWED_USERS: "fixture-allowed-user",
};

it.each<[string, NodeJS.ProcessEnv, string]>([
  ["missing Discord", {}, "Missing scoped Discord credentials"],
  [
    "invalid user",
    { ...discord, DEFAULT_DISCORD_ALLOWED_USERS: "*" },
    "Missing scoped Discord credentials",
  ],
  [
    "same bot",
    {
      ...discord,
      HOMELAB_DISCORD_BOT_TOKEN: discord.DEFAULT_DISCORD_BOT_TOKEN,
    },
    "Discord identity collision",
  ],
  ["missing Photon", discord, "Default profile bindings incomplete"],
  [
    "missing Photon home",
    { ...discord, ...photonCredentials, ...photonAllowlist },
    "Default profile bindings incomplete",
  ],
  [
    "missing Discord home",
    {
      ...discord,
      DEFAULT_DISCORD_HOME_CHANNEL: undefined,
      ...photonCredentials,
      ...photonAllowlist,
      DEFAULT_PHOTON_HOME_CHANNEL: "fixture-home",
    },
    "Default profile bindings incomplete",
  ],
  [
    "unknown profile",
    { PHOTON_PROFILE: "fixture-not-a-profile" },
    "PHOTON_PROFILE must be default or homelab",
  ],
  [
    "wrong profile",
    { ...photonCredentials, ...photonAllowlist, PHOTON_PROFILE: "homelab" },
    "Photon settings must match PHOTON_PROFILE",
  ],
  [
    "duplicate receiving profiles",
    {
      ...photonCredentials,
      ...photonAllowlist,
      HOMELAB_PHOTON_ALLOWED_USERS: "fixture-other-user",
    },
    "Photon settings must not be supplied for both profiles",
  ],
  [
    "absent allowlist",
    photonCredentials,
    "Photon requires PHOTON_ALLOWED_USERS",
  ],
  [
    "blank allowlist",
    { ...photonCredentials, DEFAULT_PHOTON_ALLOWED_USERS: " " },
    "Invalid value format for default/PHOTON_ALLOWED_USERS",
  ],
  [
    "missing project secret",
    { ...photonAllowlist, DEFAULT_PHOTON_PROJECT_ID: "fixture-photon" },
    "Photon requires both project credentials",
  ],
  [
    "missing project ID",
    {
      ...photonAllowlist,
      DEFAULT_PHOTON_PROJECT_SECRET: "fixture-photon-secret",
    },
    "Photon requires both project credentials",
  ],
])(
  "rejects %s before writing either profile and permits a corrected retry",
  (_case, env, error) => {
    const output = mkdtempSync(path.join(tmpdir(), "hermes-profile-env-"));
    const run = (input: NodeJS.ProcessEnv) =>
      spawnSync("python3", [path.join(root, trial, "profile-env.py"), output], {
        encoding: "utf-8",
        env: { PATH: process.env.PATH, ...input },
      });
    const read = (profile: string) =>
      readFileSync(path.join(output, profile), "utf-8");
    try {
      expect(run(env)).toMatchObject({
        status: 1,
        stderr: `${error}\n`,
        stdout: "",
      });
      expect(() => read("default")).toThrow(/ENOENT/u);
      expect(() => read("homelab")).toThrow(/ENOENT/u);

      expect(
        run({
          ...discord,
          ...photonCredentials,
          ...photonAllowlist,
          DEFAULT_PHOTON_HOME_CHANNEL: "fixture-home",
        })
      ).toMatchObject({ status: 0, stderr: "", stdout: "" });
      expect(read("default")).toContain("PHOTON_HOME_CHANNEL='fixture-home'");
      expect(read("homelab")).toContain("DISCORD_BOT_TOKEN='fixture-second'");
      expect(read("homelab")).not.toContain("PHOTON_");
    } finally {
      rmSync(output, { force: true, recursive: true });
    }
  }
);
