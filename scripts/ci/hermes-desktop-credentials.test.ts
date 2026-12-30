import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop";
const namespace = "hermes-desktop";
const storeName = "onepassword-hermes-desktop";
const apiVersion = "external-secrets.io/v1";
const bootstrapSecretRef = {
  key: "token",
  name: "onepassword-hermes-desktop-service-account",
  namespace: "external-secrets",
};

const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

const readYaml = (file: string): readonly unknown[] =>
  parseAllDocuments(read(file)).map((document) => {
    expect(document.errors).toStrictEqual([]);
    expect(document.warnings).toStrictEqual([]);
    return document.toJS();
  });

const inventory = () => {
  const section = read("docs/secrets-inventory.md")
    .split("## Planned Hermes desktop credentials\n")[1]
    ?.split("\n## ")[0];
  if (!section) {
    throw new Error("Missing planned Hermes desktop credentials inventory");
  }
  const rows = section.split("\n").filter((line) => line.startsWith("| `"));
  const bootstrapRow = `| \`${bootstrapSecretRef.name}\` | \`${bootstrapSecretRef.namespace}\` | \`${bootstrapSecretRef.key}\` |`;
  expect(rows.filter((row) => row.startsWith(bootstrapRow))).toHaveLength(1);
  const entries = new Map<
    string,
    {
      readonly remoteRef: { readonly key: string };
      readonly secretKey: string;
    }[]
  >();
  for (const row of rows) {
    if (row.startsWith(bootstrapRow)) {
      continue;
    }
    const match =
      /^\| `(?<name>[a-z0-9-]+)` \| `hermes-desktop` \| `(?<secretKey>[A-Za-z0-9_]+)` \| `(?<pointer>[a-z0-9-]+\/[A-Za-z0-9_-]+)` \|/u.exec(
        row
      );
    const { name, pointer, secretKey } = match?.groups ?? {};
    if (!name || !secretKey || !pointer) {
      throw new Error(`Invalid Hermes credential inventory row: ${row}`);
    }
    const data = entries.get(name) ?? [];
    expect(data.map((entry) => entry.secretKey)).not.toContain(secretKey);
    data.push({ remoteRef: { key: pointer }, secretKey });
    entries.set(name, data);
  }
  expect(entries.size).toBeGreaterThan(0);
  return entries;
};

it("allows only the isolated vault and inventory-backed references, not literal credentials", () => {
  expect(readYaml(`${trial}/credentials.yaml`)).toStrictEqual([
    {
      apiVersion,
      kind: "ClusterSecretStore",
      metadata: { name: storeName },
      spec: {
        conditions: [{ namespaces: [namespace] }],
        provider: {
          onepasswordSDK: {
            auth: {
              serviceAccountSecretRef: bootstrapSecretRef,
            },
            cache: { maxSize: 64, ttl: "15m" },
            vault: namespace,
          },
        },
      },
    },
    ...[...inventory()].map(([name, data]) => ({
      apiVersion,
      kind: "ExternalSecret",
      metadata: { name, namespace },
      spec: {
        data,
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: storeName },
        target: { creationPolicy: "Owner", name },
      },
    })),
  ]);
});

it("registers credentials only in the inactive desktop trial", () => {
  expect(readYaml(`${trial}/kustomization.yaml`)).toMatchObject([
    {
      kind: "Kustomization",
      resources: expect.arrayContaining(["credentials.yaml"]),
    },
  ]);
  for (const dir of [
    "clusters/home",
    "clusters/home/base",
    ...Object.keys(deployerTargets),
  ]) {
    const kustomization = read(`${dir}/kustomization.yaml`);
    expect(kustomization).not.toMatch(/(?:hermes\/)?trial\/desktop/u);
  }
});

it("renders no paid provider ExternalSecrets for the subscription-only trial", () => {
  const rendered = execFileSync("kubectl", ["kustomize", trial], {
    cwd: root,
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: "/dev/null" },
  });
  const externalSecrets = parseAllDocuments(rendered)
    .map((document) => {
      expect(document.errors).toStrictEqual([]);
      return document.toJS() as { kind: string };
    })
    .filter((resource) => resource.kind === "ExternalSecret");
  expect(externalSecrets.length).toBeGreaterThan(0);
  expect(JSON.stringify(externalSecrets)).not.toMatch(
    /hermes-(?:default|homelab)-(?:openai|anthropic|openrouter)|(?:OPENAI|ANTHROPIC|OPENROUTER)_API_KEY/u
  );
});

it("does not select either Discord bot and writes separate scoped profile files", () => {
  expect(read(`${trial}/credentials.yaml`)).not.toMatch(
    /hermes-discord|discord-bot-(?:homelabby|jarvis)/u
  );
  expect(read(`${trial}/deployment.yaml`)).not.toMatch(
    /hermes-discord|DISCORD_BOT_TOKEN/u
  );
  const output = mkdtempSync(path.join(tmpdir(), "hermes-profile-env-"));
  const run = (env: NodeJS.ProcessEnv) =>
    spawnSync("python3", [path.join(root, trial, "profile-env.py"), output], {
      encoding: "utf-8",
      env: { PATH: process.env.PATH, ...env },
    });
  const profile = (name: string) =>
    readFileSync(path.join(output, name), "utf-8");
  try {
    expect(run({}).status).toBe(0);
    expect(profile("default")).toBe("");
    expect(profile("homelab")).toBe("");

    const scoped = run({
      DEFAULT_GITHUB_TOKEN: "fixture-default",
      DEFAULT_PHOTON_ALLOWED_USERS: "fixture-allowed-user",
      DEFAULT_PHOTON_HOME_CHANNEL: "fixture-home",
      DEFAULT_PHOTON_PROJECT_ID: "fixture-photon",
      DEFAULT_PHOTON_PROJECT_SECRET: "fixture-photon-secret",
      DISCORD_BOT_TOKEN: "fixture-homelabby-bot",
      HOMELAB_GITHUB_TOKEN: "fixture-homelab",
    });
    expect(scoped.status).toBe(0);
    expect(profile("default")).toBe(
      [
        "GITHUB_TOKEN='fixture-default'",
        "PHOTON_PROJECT_ID='fixture-photon'",
        "PHOTON_PROJECT_SECRET='fixture-photon-secret'",
        "PHOTON_ALLOWED_USERS='fixture-allowed-user'",
        "PHOTON_HOME_CHANNEL='fixture-home'",
        "GH_TOKEN='fixture-default'",
        "",
      ].join("\n")
    );
    expect(profile("homelab")).toBe(
      "GITHUB_TOKEN='fixture-homelab'\nGH_TOKEN='fixture-homelab'\n"
    );

    expect(run({ DEFAULT_GITHUB_TOKEN: "invalid\nfixture" })).toMatchObject({
      status: 1,
      stderr: "Invalid value format for default/GITHUB_TOKEN\n",
    });
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
});
