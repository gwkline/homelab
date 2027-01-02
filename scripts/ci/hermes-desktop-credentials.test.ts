import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop";
const protectedApi = "deploy/hermes/trial/protected-api";
const namespace = "hermes-desktop";
const storeName = "onepassword-hermes-desktop";
const apiVersion = "external-secrets.io/v1";
const bootstrapSecretRef = {
  key: "token",
  name: "onepassword-hermes-desktop-service-account",
  namespace: "external-secrets",
};

const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

interface Resource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec?: unknown;
}

const render = (directory: string) =>
  parseAllDocuments(
    execFileSync("kubectl", ["kustomize", directory], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
      maxBuffer: 16 * 1024 * 1024,
    })
  ).map((document) => {
    expect(document.errors).toStrictEqual([]);
    return document.toJS() as Resource;
  });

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
        target: {
          creationPolicy: "Owner",
          name,
          ...([
            "hermes-browser-auth",
            "hermes-discord-default",
            "hermes-discord-homelab",
            "hermes-opencode-go",
          ].includes(name)
            ? { deletionPolicy: "Retain" }
            : {}),
        },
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

it("renders only the opt-in desktop bearer pair with separate vaults and targets", () => {
  const desktop = {
    name: "hermes-console-api",
    namespace,
    store: storeName,
  };
  const actions = {
    name: "hermes-desktop-console-api",
    namespace: "agents",
    store: "onepassword",
  };
  expect(
    render(protectedApi).toSorted((a, b) =>
      a.metadata.name.localeCompare(b.metadata.name)
    )
  ).toStrictEqual(
    [desktop, actions].map(({ name, namespace: resourceNamespace, store }) => ({
      apiVersion,
      kind: "ExternalSecret",
      metadata: { name, namespace: resourceNamespace },
      spec: {
        data: [{ remoteRef: { key: `${name}/token` }, secretKey: "token" }],
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: store },
        target: { creationPolicy: "Owner", name },
      },
    }))
  );
});

it("keeps bearer provisioning opt-in and binds the new client secret only to Actions", () => {
  const trialResources = render(trial);
  const homeResources = render("clusters/home");
  const isBearer = ({ kind, metadata }: Resource) =>
    (kind === "ExternalSecret" || kind === "Secret") &&
    ["hermes-console-api", "hermes-desktop-console-api"].includes(
      metadata.name
    );
  expect(trialResources.filter(isBearer)).toStrictEqual([]);
  expect(homeResources.filter(isBearer)).toStrictEqual([]);

  const deployment = (
    resources: readonly Resource[],
    name: string,
    kind = "Deployment"
  ) =>
    resources.find(
      (entry) => entry.kind === kind && entry.metadata.name === name
    );
  const bindings = (
    name: string,
    optional: boolean,
    secret = "hermes-console-api"
  ) => ({
    name,
    valueFrom: {
      secretKeyRef: { key: "token", name: secret, optional },
    },
  });
  expect(deployment(trialResources, namespace)).toMatchObject({
    spec: {
      template: {
        spec: {
          initContainers: expect.arrayContaining([
            expect.objectContaining({
              env: expect.arrayContaining([
                bindings("DEFAULT_API_SERVER_KEY", true),
              ]),
              name: "prepare-state",
            }),
          ]),
        },
      },
    },
  });

  const actions = deployment(homeResources, "console-actions");
  expect(actions).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: expect.arrayContaining([
            expect.objectContaining({
              env: expect.arrayContaining([
                bindings(
                  "CONSOLE_HERMES_API_KEY",
                  false,
                  "hermes-desktop-console-api"
                ),
                {
                  name: "CONSOLE_HERMES_URL",
                  value:
                    "http://hermes-desktop-api.hermes-desktop.svc.cluster.local:8642",
                },
              ]),
              name: "console-actions",
            }),
          ]),
        },
      },
    },
  });
  expect(JSON.stringify(actions)).not.toContain('"hermes-console-api"');
  expect(deployment(homeResources, "hermes", "StatefulSet")).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: expect.arrayContaining([
            expect.objectContaining({
              env: expect.arrayContaining([bindings("API_SERVER_KEY", true)]),
              name: "hermes",
            }),
          ]),
        },
      },
    },
  });
  expect(
    JSON.stringify(homeResources.filter((entry) => entry !== actions))
  ).not.toContain("hermes-desktop-console-api");
}, 30_000);

it("runs the documented Bash probe against synthetic auth and session responses", () => {
  const snippet = read("docs/hermes-desktop-secrets.md")
    .split("   ```bash\n")[1]
    ?.split("\n   ```")[0]
    ?.replaceAll(/^ {3}/gmu, "");
  if (!snippet) {
    throw new Error("Missing documented Bash probe");
  }
  const fixture = String.raw`
import os
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

class Fixture(BaseHTTPRequestHandler):
    mode = "correct"

    def do_GET(self):
        assert self.path == "/api/sessions?limit=1"
        auth = self.headers.get("Authorization")
        accepted = (
            auth == "Bearer fixture"
            or (self.mode == "any bearer" and auth is not None)
            or (self.mode == "no bearer allowed" and auth is None)
        )
        self.send_response(200 if accepted else 403 if auth else 401)
        self.end_headers()
        if accepted:
            body = {
                "HTML": b"<html>not session JSON</html>",
                "invalid session": b'{"data":[{"id":"fixture"}]}',
                "empty sessions": b'{"data":[]}',
            }.get(self.mode, b'{"data":[{"id":"fixture","source":"api","started_at":0}]}')
            self.wfile.write(body)

    def log_message(self, *_args):
        pass

with tempfile.TemporaryDirectory() as directory, HTTPServer(("127.0.0.1", 0), Fixture) as server:
    kubectl = Path(directory) / "kubectl"
    kubectl.write_text('#!/bin/sh\nprintf "%s" Zml4dHVyZQ==\nexit "$FIXTURE_KUBECTL_EXIT"\n')
    kubectl.chmod(0o700)
    snippet = sys.stdin.read().replace("18642", str(server.server_port))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        for mode, shell, upstream, expected in [
            ("correct", "bash", "0", 0),
            ("empty sessions", "sh", "0", 0),
            ("no bearer allowed", "bash", "0", 1),
            ("any bearer", "bash", "0", 1),
            ("HTML", "bash", "0", 1),
            ("invalid session", "bash", "0", 1),
            ("correct", "bash", "13", 1),
        ]:
            Fixture.mode = mode
            result = subprocess.run(
                [shell, "-c", snippet],
                capture_output=True, text=True, timeout=10,
                env={"PATH": directory + os.pathsep + os.environ["PATH"],
                     "HOME": directory, "FIXTURE_KUBECTL_EXIT": upstream},
            )
            assert result.returncode == expected and result.stderr == "", (mode, shell, upstream, result)
            expected_line = "PASS" if expected == 0 else "FAIL"
            assert result.stdout == f"Protected API probe: {expected_line}\n", (mode, result.stdout)
    finally:
        server.shutdown()
`;
  const result = spawnSync("python3", ["-c", fixture], {
    encoding: "utf-8",
    env: { PATH: process.env.PATH },
    input: snippet,
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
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

it("keeps Discord and Photon scoped while sharing the Go subscription", () => {
  const output = mkdtempSync(path.join(tmpdir(), "hermes-profile-env-"));
  const run = (env: NodeJS.ProcessEnv) =>
    spawnSync("python3", [path.join(root, trial, "profile-env.py"), output], {
      encoding: "utf-8",
      env: { PATH: process.env.PATH, ...env },
    });
  const profile = (name: string) =>
    readFileSync(path.join(output, name), "utf-8");
  try {
    const scoped = run({
      DEFAULT_DISCORD_ALLOWED_USERS: "123",
      DEFAULT_DISCORD_BOT_TOKEN: "fixture-first",
      DEFAULT_DISCORD_HOME_CHANNEL: "456",
      DEFAULT_GITHUB_TOKEN: "fixture-default",
      DEFAULT_OPENCODE_GO_API_KEY: "fixture-go",
      DEFAULT_PHOTON_ALLOWED_USERS: "fixture-allowed-user",
      DEFAULT_PHOTON_HOME_CHANNEL: "fixture-home",
      DEFAULT_PHOTON_PROJECT_ID: "fixture-photon",
      DEFAULT_PHOTON_PROJECT_SECRET: "fixture-photon-secret",
      HOMELAB_DISCORD_ALLOWED_USERS: "789",
      HOMELAB_DISCORD_BOT_TOKEN: "fixture-second",
      HOMELAB_GITHUB_TOKEN: "fixture-homelab",
      HOMELAB_OPENCODE_GO_API_KEY: "fixture-go",
    });
    expect(scoped.status).toBe(0);
    expect(profile("default")).toBe(
      [
        "OPENCODE_GO_API_KEY='fixture-go'",
        "GITHUB_TOKEN='fixture-default'",
        "DISCORD_BOT_TOKEN='fixture-first'",
        "DISCORD_ALLOWED_USERS='123'",
        "DISCORD_HOME_CHANNEL='456'",
        "PHOTON_PROJECT_ID='fixture-photon'",
        "PHOTON_PROJECT_SECRET='fixture-photon-secret'",
        "PHOTON_ALLOWED_USERS='fixture-allowed-user'",
        "PHOTON_HOME_CHANNEL='fixture-home'",
        "GH_TOKEN='fixture-default'",
        "",
      ].join("\n")
    );
    expect(profile("homelab")).toBe(
      [
        "OPENCODE_GO_API_KEY='fixture-go'",
        "GITHUB_TOKEN='fixture-homelab'",
        "DISCORD_BOT_TOKEN='fixture-second'",
        "DISCORD_ALLOWED_USERS='789'",
        "GH_TOKEN='fixture-homelab'",
        "",
      ].join("\n")
    );

    expect(run({ DEFAULT_GITHUB_TOKEN: "invalid\nfixture" })).toMatchObject({
      status: 1,
      stderr: "Invalid value format for default/GITHUB_TOKEN\n",
    });
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
});
