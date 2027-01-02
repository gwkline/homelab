FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS board-cli
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/console-board/package.json apps/console-board/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  bun install --frozen-lockfile --production --ignore-scripts --filter ./apps/console-board

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages/process/package.json packages/process/
COPY tools/t3code/package.json tools/t3code/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./ --filter ./packages/process --filter ./tools/t3code

FROM build AS skills-build
COPY packages/process/ packages/process/
COPY tools/skills/package.json tools/skills/
COPY tools/skills/src/ tools/skills/src/
RUN npm --prefix tools/skills run build

FROM build AS t3code-tools
COPY packages/process/ packages/process/
COPY tools/workspace/src/ tools/workspace/src/
COPY tools/t3code/ tools/t3code/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  bun build --compile tools/t3code/init-workspace-cli.ts --outfile /init-workspace \
  && bun build --compile tools/t3code/inhibit-stub.ts --outfile /systemd-inhibit \
  && bun build --compile tools/t3code/docker-port-client.mjs --outfile /docker-port-client
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime-links
RUN --mount=type=bind,from=t3code-tools,source=/systemd-inhibit,target=/usr/local/lib/systemd-inhibit \
  ln -s /usr/local/lib/init-workspace /usr/local/bin/init-workspace \
  && ln -s /usr/local/lib/systemd-inhibit /usr/local/bin/systemd-inhibit \
  && /usr/local/bin/systemd-inhibit --what=sleep /bin/echo inhibit-smoke-ok \
  && ln -s /usr/local/lib/work-resource-guard/launch /usr/local/bin/work-resource-guard \
  && ln -s /usr/local/lib/work-resource-guard/launch /usr/local/bin/install-work-build-shims

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime-apt

# python3/make/g++ build node-pty (a native dep of t3) when no prebuild
# matches the platform; g++ also links cargo builds.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      git ca-certificates openssh-client python3 make g++ curl unzip util-linux \
  && rm -rf /var/lib/apt/lists/*

FROM runtime-apt AS guard-build
WORKDIR /src
COPY tools/resource-guard/ tools/resource-guard/
COPY tools/build-shims/ tools/build-shims/
RUN --mount=type=bind,from=build,source=/src/node_modules,target=/src/node_modules \
  node tools/resource-guard/build.ts /guard

FROM runtime-apt
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Playwright/Chromium system libraries: the work agent runs headless
# browser probes (Playwright + chrome-headless-shell), and slim node
# images ship none of the X11/ATK/audio stack Chromium links against.
# Headless needs no display server, so no xvfb. Without these the agent
# falls back to a fragile chrome-headless-shell workaround.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 \
      libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 \
      libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libx11-xcb1 \
      libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 \
      libxrandr2 \
  && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:${PATH}:/home/node/.t3/cache/cargo/bin
# Read-only cluster inspection; the pod's ServiceAccount only gets get/list.
RUN --mount=type=bind,from=t3code-tools,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install rust gh kubectl

# uv: work-repo installs run `uv sync`. depot: reproduce work CI's
# `depot bake` builds (inert without DEPOT_TOKEN).
# Bump each version and its digests together.
# renovate: datasource=github-releases depName=astral-sh/uv
ARG UV_VERSION=0.13.8
ARG UV_SHA256_X86_64=5acfd9177cfecf0bf87578f059728215ccc884388988f55f7a65041b57387d91
ARG UV_SHA256_AARCH64=74f2f5c6024d397481db228db8fc25eed420db192243f88438c118e7e013e585
# renovate: datasource=github-releases depName=depot/cli extractVersion=^v(?<version>.+)$
ARG DEPOT_VERSION=2.103.13
ARG DEPOT_SHA256_AMD64=342d19d914a5f31045f9fcc8fd462a140a73cac5c278e7838eb645f1075e7326
ARG DEPOT_SHA256_ARM64=2537d9342eecaed93a5e831d684006e2a7330d4a3e11d6a96eff751d1757d498
RUN ARCH="$(uname -m)" \
  && case "$ARCH" in \
       x86_64|amd64) UARCH=x86_64; DARCH=amd64; UV_SHA256="${UV_SHA256_X86_64}"; DEPOT_SHA256="${DEPOT_SHA256_AMD64}" ;; \
       arm64|aarch64) UARCH=aarch64; DARCH=arm64; UV_SHA256="${UV_SHA256_AARCH64}"; DEPOT_SHA256="${DEPOT_SHA256_ARM64}" ;; \
       *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;; \
     esac \
  && uv_asset="uv-${UARCH}-unknown-linux-gnu.tar.gz" \
  && curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${uv_asset}" -o "/tmp/${uv_asset}" \
  && echo "${UV_SHA256}  /tmp/${uv_asset}" | sha256sum -c - \
  && tar -xzf "/tmp/${uv_asset}" -C /tmp \
  && cp "/tmp/uv-${UARCH}-unknown-linux-gnu/uv" "/tmp/uv-${UARCH}-unknown-linux-gnu/uvx" /usr/local/bin/ \
  && uv --version \
  && depot_asset="depot_${DEPOT_VERSION}_linux_${DARCH}.tar.gz" \
  && curl -fsSL "https://github.com/depot/cli/releases/download/v${DEPOT_VERSION}/${depot_asset}" -o "/tmp/${depot_asset}" \
  && echo "${DEPOT_SHA256}  /tmp/${depot_asset}" | sha256sum -c - \
  && mkdir -p /tmp/depot-cli \
  && tar -xzf "/tmp/${depot_asset}" -C /tmp/depot-cli \
  && cp /tmp/depot-cli/bin/depot /usr/local/bin/depot \
  && depot --version \
  && rm -rf /tmp/uv* /tmp/depot*

RUN --mount=type=bind,from=t3code-tools,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs --mount=type=cache,target=/root/.npm \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install agent-clis

# The launcher fetches the release on first use. Check it at build time
# without baking root's runtime cache into the image used by node.
# 0.1.14 stable: Cursor provider via the official Cursor SDK (Settings ->
# Providers sign-in or CURSOR_API_KEY; no CLI needed) and orchestrator V2.
# renovate: datasource=npm depName=t3
ARG T3_VERSION=0.1.14
# renovate: datasource=npm depName=opencode-ai
ARG OPENCODE_BETA_VERSION=0.0.0-beta-202608110357
RUN --mount=type=cache,target=/root/.npm --mount=type=tmpfs,target=/root/.t3 \
  npm install -g "t3@${T3_VERSION}" \
  && npm install -g --prefix /opt/opencode-v2 "opencode-ai@${OPENCODE_BETA_VERSION}" \
  && ln -sf /opt/opencode-v2/bin/opencode /usr/local/bin/opencode-beta \
  && opencode-beta --version \
  && t3 --version

# Keep client-only installation after the existing expensive tool layers.
RUN --mount=type=bind,from=t3code-tools,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install docker-client

COPY --from=board-cli /app/node_modules/ /opt/board/node_modules/
COPY --chmod=0555 apps/shared/vb.sh /usr/local/bin/vb
COPY apps/shared/skills-lib.sh /usr/local/lib/skills-lib.sh
COPY apps/shared/work-resource-guard-profile.sh /etc/profile.d/work-resource-guard.sh
COPY --link --from=skills-build --chown=0:0 --chmod=0555 /src/tools/skills/dist/main.mjs /usr/local/lib/skills-sync/main.mjs
COPY --link --from=guard-build /guard/ /usr/local/lib/work-resource-guard/
COPY --link --from=t3code-tools --chmod=0555 /init-workspace /systemd-inhibit /docker-port-client /usr/local/lib/
COPY --link --from=runtime-links /usr/local/bin/ /usr/local/bin/

ENV DATA_DIR=/data
USER node
EXPOSE 3773

ENTRYPOINT ["/usr/local/bin/init-workspace"]
