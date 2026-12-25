// renovate: datasource=github-releases depName=cli/cli extractVersion=^v(?<version>.+)$
export const GH_VERSION = "2.104.0";
// renovate: datasource=github-releases depName=kubernetes/kubernetes extractVersion=^v(?<version>.+)$
export const KUBECTL_VERSION = "1.37.2";
// renovate: datasource=github-tags depName=rust-lang/rust
export const RUST_VERSION = "1.100.0";
// renovate: datasource=github-tags depName=rust-lang/rustup
export const RUSTUP_VERSION = "1.29.3";
// renovate: datasource=npm depName=@openai/codex
export const CODEX_VERSION = "0.169.0";
// renovate: datasource=npm depName=@anthropic-ai/claude-code
export const CLAUDE_CODE_VERSION = "2.1.325";
// renovate: datasource=npm depName=opencode-ai
export const OPENCODE_VERSION = "1.19.5";
// renovate: datasource=custom.cursor-agent depName=cursor-agent extractVersion=^DOWNLOAD_URL="https://downloads\.cursor\.com/lab/(?<version>[^/]+)/
export const CURSOR_AGENT_VERSION = "2026.11.13-eacade1";
const DOCKER_VERSION = "29.10.0";
const COMPOSE_VERSION = "5.8.0";
const BUILDX_VERSION = "0.39.0";
// renovate: datasource=github-releases depName=kubernetes/kubernetes extractVersion=^v(?<version>.+)$
export const KUBECTL_CI_VERSION = "1.36.6";
// renovate: datasource=github-releases depName=koalaman/shellcheck extractVersion=^v(?<version>.+)$
export const SHELLCHECK_VERSION = "0.11.0";
// renovate: datasource=github-releases depName=gitleaks/gitleaks extractVersion=^v(?<version>.+)$
export const GITLEAKS_VERSION = "8.30.1";
// renovate: datasource=github-releases depName=rhysd/actionlint extractVersion=^v(?<version>.+)$
export const ACTIONLINT_VERSION = "1.7.12";
// renovate: datasource=github-releases depName=zizmorcore/zizmor extractVersion=^v(?<version>.+)$
export const ZIZMOR_VERSION = "1.32.0";
// renovate: datasource=github-releases depName=hadolint/hadolint extractVersion=^v(?<version>.+)$
export const HADOLINT_VERSION = "2.15.1";

export type Arch = "amd64" | "arm64";
export interface Pin<A extends Arch = Arch> {
  readonly version: string;
  readonly sha256: Readonly<Record<A, string>>;
}

interface NpmPin {
  readonly version: string;
  readonly packageName: string;
}

// Bump each asset version and its recorded checksums together.
export const pins = {
  actionlint: {
    sha256: {
      amd64: "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
    },
    version: ACTIONLINT_VERSION,
  },
  buildx: {
    sha256: {
      amd64: "5fb31a097304fbf6dd4038649a0decf32c2b9510e4047acd7d68b9d700c46194",
      arm64: "722cdcdfdd6f3fb943fa1ba75102d057feb18ba72aab93b1b0a8cf2b2b48a25f",
    },
    version: BUILDX_VERSION,
  },
  claude: {
    packageName: "@anthropic-ai/claude-code",
    version: CLAUDE_CODE_VERSION,
  },
  codex: { packageName: "@openai/codex", version: CODEX_VERSION },
  compose: {
    sha256: {
      amd64: "b8840f5008c447f41fce0a57ae3adeab42c89b1eb6e6012524bcabbfb4ffbaf6",
      arm64: "1a9c918b2fb49b9c87f0018c64b5abd0d30715155e98dc939779fbaee6c414d3",
    },
    version: COMPOSE_VERSION,
  },
  cursorAgent: {
    sha256: {
      amd64: "c02e4321f20d691ee03af94d29948dc3a81c6c34e7328da7bb1afade4c75812f",
      arm64: "e4ba0611045a24d1cf78f021d34c19461680fc7234c19c1f981f1cc169f70cdc",
    },
    version: CURSOR_AGENT_VERSION,
  },
  docker: {
    sha256: {
      amd64: "7c1ebadc65c716cdc6d35fc78759ed0e4317debf43c21dd12f066f2006999def",
      arm64: "6e5159e8b5615e0c0c2954a2a1a2a12bc65f5d9b603595dba24a10cb367408cd",
    },
    version: DOCKER_VERSION,
  },
  gh: {
    sha256: {
      amd64: "98cb101ad87dbbd3f6b2f2bfcbd43197ccd07643140121d8a9cfaa91eadbc24e",
      arm64: "cb34cefc6f4e77b90731374a2b737516bb8f3033c6ca46aa949e5344f68069e3",
    },
    version: GH_VERSION,
  },
  gitleaks: {
    sha256: {
      amd64: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
    },
    version: GITLEAKS_VERSION,
  },
  hadolint: {
    sha256: {
      amd64: "c7187db94eeeeca956519a6af171adc31453941a1e777961f6e680f697c8c507",
    },
    version: HADOLINT_VERSION,
  },
  kubectl: {
    sha256: {
      amd64: "c04487523e7aa7d1493f7808174c899db93d7a9cf57531420cd76b9bd415f8f4",
      arm64: "fcc16f63186659d9722014b7e02d5fdd2d4e669cb8c0ab66365d7d3b8ba03509",
    },
    version: KUBECTL_VERSION,
  },
  kubectlCi: {
    sha256: {
      amd64: "29818b6729dc9262b692307470d0558d027725e738be5dd47c760261868a2634",
    },
    version: KUBECTL_CI_VERSION,
  },
  opencode: { packageName: "opencode-ai", version: OPENCODE_VERSION },
  rust: { version: RUST_VERSION },
  rustup: {
    sha256: {
      amd64: "b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55",
      arm64: "9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282",
    },
    version: RUSTUP_VERSION,
  },
  shellcheck: {
    sha256: {
      amd64: "b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6",
    },
    version: SHELLCHECK_VERSION,
  },
  zizmor: {
    sha256: {
      amd64: "bb110cc765eca9cd7efb2e284a956be5974c60027b0970f16397d86208a9957b",
    },
    version: ZIZMOR_VERSION,
  },
} satisfies Record<
  "gh" | "kubectl" | "rustup" | "cursorAgent" | "docker" | "compose" | "buildx",
  Pin
> &
  Record<
    | "kubectlCi"
    | "shellcheck"
    | "gitleaks"
    | "actionlint"
    | "zizmor"
    | "hadolint",
    Pin<"amd64">
  > &
  Record<"codex" | "claude" | "opencode", NpmPin> & {
    readonly rust: { readonly version: string };
  };
