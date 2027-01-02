FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS board-cli
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/console-board/package.json apps/console-board/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  bun install --frozen-lockfile --production --ignore-scripts --filter ./apps/console-board

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS skills-build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages/process/package.json packages/process/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./ --filter ./packages/process
COPY packages/process/ packages/process/
COPY tools/skills/package.json tools/skills/
COPY tools/skills/src/ tools/skills/src/
RUN npm --prefix tools/skills run build
COPY tools/workspace/src/ tools/workspace/src/
COPY apps/hermes/src/ apps/hermes/src/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  bun build --compile apps/hermes/src/main.ts --outfile /run-hermes
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs

# Upstream distributes hermes-agent as an image (its setup.py refuses pip
# builds), so we build on their pinned release.
FROM nousresearch/hermes-agent:v0.23.1@sha256:276d44685c65c0cb2a25f190b63c65c8906f9dc76486fb1c05ae71b5826bda08

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=skills-build --chown=0:0 --chmod=0555 /usr/local/bin/node /usr/local/lib/skills-sync/node
# Baked in so every shell finds gh on PATH, independent of the PVC.
RUN --mount=type=bind,from=skills-build,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  /usr/local/lib/skills-sync/node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install kubectl gh

COPY --from=board-cli /app/node_modules/ /opt/board/node_modules/
COPY --chmod=0555 apps/shared/vb.sh /usr/local/bin/vb
COPY apps/shared/skills-lib.sh /usr/local/lib/skills-lib.sh
COPY --link --from=skills-build --chown=0:0 --chmod=0555 /src/tools/skills/dist/main.mjs /usr/local/lib/skills-sync/main.mjs
COPY --link --from=skills-build --chown=0:0 --chmod=0555 /run-hermes /usr/local/lib/hermes/run-hermes

# HERMES_HOME is a PVC, so the entrypoint (not this build) copies the Photon
# sidecar sources into $HERMES_HOME/photon/sidecar.
ENV DATA_DIR=/data \
    HERMES_HOME=/data/hermes

# The pod's runAsUser, not upstream's hermes user (10000): the PVC is owned
# by fsGroup 1000.
USER 1000:1000
ENTRYPOINT ["/usr/local/lib/hermes/run-hermes"]
