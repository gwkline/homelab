import { readFileSync } from "node:fs";

const profiles = ["personal", "work"] as const;
export const hubPort = 8317;
const clients = (profile: "personal" | "work") => {
  const hub = `http://cliproxyapi-${profile}.agents.svc.cluster.local:${hubPort}`;
  const clientSetup = `#!/bin/sh
set -eu
key=$(cat /opt/cliproxyapi/${profile}/token)
test -n "$key"
`;
  return {
    [`claude-${profile}`]: `${clientSetup}export ANTHROPIC_BASE_URL="${hub}"
export ANTHROPIC_AUTH_TOKEN="$key"
unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
exec /usr/local/bin/claude "$@"
`,
    // No indented or continued lines: kustomize and our YAML writer disagree on
    // how those fold, which would detach the options from the command.
    [`codex-${profile}`]: `${clientSetup}export CLIPROXY_API_KEY="$key"
${[
  'model_provider="cliproxy"',
  'model_providers.cliproxy.name="CLIProxyAPI"',
  `model_providers.cliproxy.base_url="${hub}/v1"`,
  'model_providers.cliproxy.wire_api="responses"',
  'model_providers.cliproxy.env_key="CLIPROXY_API_KEY"',
  "model_providers.cliproxy.requires_openai_auth=false",
  "model_providers.cliproxy.supports_websockets=true",
]
  .map((option) => `set -- -c '${option}' "$@"`)
  .join("\n")}
exec /usr/local/bin/codex "$@"
`,
  };
};

export const hubTools = {
  ...clients("personal"),
  ...clients("work"),
  // Indentation goes for the same folding reason as in the Codex launchers.
  "t3-providers.mjs": readFileSync(
    new URL("t3-providers.mjs", import.meta.url),
    "utf-8"
  ).replaceAll(/^ +/gmu, ""),
};

// Every personal T3 instance mounts the same launchers and client keys.
export const hubClientMounts = [
  { mountPath: "/opt/cliproxyapi/bin", name: "hub-tools", readOnly: true },
  ...profiles.map((profile) => ({
    mountPath: `/opt/cliproxyapi/${profile}`,
    name: `hub-${profile}`,
    readOnly: true,
  })),
];

// Optional: an instance can roll before bootstrap provisions the hubs.
export const hubClientVolumes = [
  {
    configMap: { defaultMode: 365, name: "cliproxyapi-tools", optional: true },
    name: "hub-tools",
  },
  ...profiles.map((profile) => ({
    name: `hub-${profile}`,
    secret: { optional: true, secretName: `cliproxyapi-${profile}-client` },
  })),
];

export const hubEgress = profiles.map((profile) => ({
  ports: [{ port: hubPort, protocol: "TCP" as const }],
  to: [{ podSelector: { matchLabels: { app: `cliproxyapi-${profile}` } } }],
}));
