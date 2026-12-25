# Factory coding worker: ephemeral, unattended, no server. Shares t3code's
# toolchain installers; differs by having no t3 serve, no pairing, no
# persistent volumes, and explicit /task (input) and /out (output) dirs.

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS worker-build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/process/package.json packages/process/
RUN npm ci --workspace packages/process --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY apps/factory/worker/main.ts apps/factory/worker/lifecycle.ts apps/factory/worker/brief.ts apps/factory/worker/
RUN ./node_modules/.bin/esbuild apps/factory/worker/main.ts --bundle --platform=node --target=node24 \
      --format=esm --outfile=/worker.mjs \
      --banner:js="import { createRequire as bundleCreateRequire } from 'node:module'; const require = bundleCreateRequire(import.meta.url);"
COPY apps/factory/worker/smoke-test-main.ts apps/factory/worker/smoke-test.ts apps/factory/worker/
RUN ./node_modules/.bin/esbuild apps/factory/worker/smoke-test-main.ts --bundle --platform=node --target=node24 \
      --format=esm --outfile=/smoke-test.mjs \
      --banner:js="import { createRequire as bundleCreateRequire } from 'node:module'; const require = bundleCreateRequire(import.meta.url);"
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS skills-build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/process/package.json packages/process/
RUN --mount=type=cache,target=/root/.npm npm ci -w packages/process --include-workspace-root --no-audit --no-fund
COPY packages/process/ packages/process/
COPY tools/skills/package.json tools/skills/
COPY tools/skills/src/ tools/skills/src/
RUN npm --prefix tools/skills run build
COPY apps/factory/worker/prepare-main.ts apps/factory/worker/prepare.ts apps/factory/worker/
RUN ./node_modules/.bin/esbuild apps/factory/worker/prepare-main.ts --bundle --platform=node --target=node24 --format=esm --outfile=dist/prepare.mjs

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      git ca-certificates openssh-client python3 make g++ curl unzip xz-utils \
  && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:${PATH}
RUN --mount=type=bind,from=worker-build,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install rust gh
RUN --mount=type=bind,from=worker-build,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs --mount=type=cache,target=/root/.npm \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install agent-clis

# P-Stack agent workflows: the official Cursor plugin tree, pinned to an
# upstream commit.
ARG PSTACK_REPO=cursor/plugins
ARG PSTACK_REF=efa2a531985e0a8084d36ff3cf87233be8a9f34b
ARG PSTACK_VERSION=0.14.7
RUN curl -fsSL "https://codeload.github.com/${PSTACK_REPO}/tar.gz/${PSTACK_REF}" \
      -o /tmp/pstack.tar.gz \
  && mkdir -p /opt/pstack \
  && tar -xzf /tmp/pstack.tar.gz -C /opt/pstack --strip-components=2 --wildcards "*/pstack/*" \
  && test -f /opt/pstack/.cursor-plugin/plugin.json \
  && grep -q "\"version\": \"${PSTACK_VERSION}\"" /opt/pstack/.cursor-plugin/plugin.json \
  && grep -q "License" /opt/pstack/LICENSE \
  && rm /tmp/pstack.tar.gz

# Typed run-input schema and pinned verification skills (manifest.json
# carries the content sha the smoke test enforces).
COPY apps/factory/worker/brief.schema.json /usr/local/share/worker/brief.schema.json
COPY apps/factory/worker/skills /usr/local/share/worker/skills

# node:24 already ships the non-root node user (uid 1000). The agent runs
# untrusted text, so nothing in the image may raise privilege: strip every
# setuid/setgid bit the base image and packages ship (su, mount, ssh-keysign…).
RUN ln -s /usr/local/share/worker/main.mjs /usr/local/bin/entrypoint \
  && mkdir -p /task /out /work && chown -R node:node /task /out /work \
  && find / -xdev -type f -perm /6000 -exec chmod ug-s {} +
USER node
WORKDIR /work

COPY --from=worker-build --chmod=755 --chown=root:root /worker.mjs /usr/local/share/worker/main.mjs
# Root-owned so the agent cannot change what the worker runs or sources.
COPY --chmod=644 --chown=root:root apps/shared/skills-lib.sh /usr/local/lib/skills-lib.sh
COPY --from=skills-build --chown=0:0 --chmod=0555 /src/tools/skills/dist/main.mjs /usr/local/lib/skills-sync/main.mjs
# The Job's initContainer: clone + skills sync, the only step with a GitHub token.
COPY --from=skills-build --chown=0:0 --chmod=0555 /src/dist/prepare.mjs /opt/factory-prepare/apps/factory/worker/main.mjs
COPY --chmod=755 --chown=root:root apps/factory/worker/prepare /usr/local/bin/prepare
# Private skills the entrypoint syncs before the agent runs. A Job may
# override SKILLS_REF (full SHA, verified by the sync) or SKILLS_ALLOWLIST.
ENV SKILLS_REF=445e4255288732efb00c8878151610c2669f5e93 \
    SKILLS_ALLOWLIST="software-development/homelab-k3s-ops software-development/poteto-mode" \
    SKILLS_TARGET=/work/skills-generated \
    SKILLS_STATUS_FILE=/out/skills-sync.json
COPY --from=worker-build --chmod=755 --chown=root:root /smoke-test.mjs /usr/local/bin/smoke-test

ENTRYPOINT ["/usr/local/bin/entrypoint"]
