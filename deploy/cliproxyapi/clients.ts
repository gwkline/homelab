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
    [`codex-${profile}`]: String.raw`${clientSetup}export CLIPROXY_API_KEY="$key"
exec /usr/local/bin/codex \
  -c 'model_provider="cliproxy"' \
  -c 'model_providers.cliproxy.name="CLIProxyAPI"' \
  -c 'model_providers.cliproxy.base_url="${hub}/v1"' \
  -c 'model_providers.cliproxy.wire_api="responses"' \
  -c 'model_providers.cliproxy.env_key="CLIPROXY_API_KEY"' \
  -c 'model_providers.cliproxy.requires_openai_auth=false' \
  -c 'model_providers.cliproxy.supports_websockets=true' "$@"
`,
  };
};

export const hubTools = { ...clients("personal"), ...clients("work") };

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
