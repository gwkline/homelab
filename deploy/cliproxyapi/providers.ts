interface KeyProvider {
  baseUrl: string;
  forwardHeaders?: readonly string[];
  // The 1Password item, and the prefix clients put before the model name.
  item: string;
  models: readonly string[];
  secretKey: string;
}

// OpenCode Go also resells Claude, GPT and Grok models. Those stay out of this
// list because the signed-in accounts already serve them.
export const personalKeyProviders: readonly KeyProvider[] = [
  {
    baseUrl: "https://opencode.ai/zen/go/v1",
    // Go rejects requests without the client's own session id.
    forwardHeaders: [
      "User-Agent",
      "X-Claude-Code-Session-Id",
      "session-id",
      "session_id",
      "x-opencode-session",
    ],
    item: "opencode-go",
    models: [
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "glm-5.3-flash",
      "glm-5.4",
      "kimi-k3.1-pro",
      "kimi-k3.2-flash",
      "mimo-v2.6-pro",
      "minimax-m4",
      "qwen3.8-flash",
      "qwen4-max",
      "step-5",
    ],
    secretKey: "opencode",
  },
  {
    baseUrl: "https://openrouter.ai/api/v1",
    item: "openrouter",
    // OpenRouter moves each "~" name to the vendor's newest release.
    models: [
      "~deepseek/deepseek-pro-latest",
      "~google/gemini-flash-latest",
      "~google/gemini-pro-latest",
      "~moonshotai/kimi-pro-latest",
      "~z-ai/glm-latest",
    ],
    secretKey: "openrouter",
  },
];

const providerLines = (provider: KeyProvider) => [
  `    - name: ${provider.item}`,
  `      prefix: ${provider.item}`,
  `      base-url: ${provider.baseUrl}`,
  ...(provider.forwardHeaders
    ? [
        "      headers:",
        ...provider.forwardHeaders.map(
          (header) => `        ${header}: "$${header}"`
        ),
      ]
    : []),
  "      keys:",
  `        - api-key: {{ .${provider.secretKey} | trim | toJson }}`,
  "      models:",
  ...provider.models.flatMap((model) => [
    `        - name: "${model}"`,
    `          alias: "${model.replace(/^~/u, "")}"`,
  ]),
];

export const keyProviderConfig = (providers: readonly KeyProvider[]) =>
  providers.length === 0
    ? ""
    : `${[
        "api-keys:",
        "  openai-compatibility:",
        ...providers.flatMap(providerLines),
      ].join("\n")}\n`;

export const keyProviderRefs = (providers: readonly KeyProvider[]) =>
  providers.map(({ item, secretKey }) => ({
    remoteRef: { key: `${item}/token` },
    secretKey,
  }));
