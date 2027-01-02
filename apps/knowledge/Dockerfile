FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY apps/knowledge/package.json apps/knowledge/
# The build bundles the TS source of @homelab/domain, @homelab/pg and
# @homelab/process (the ingest entry's git plumbing runs its child
# processes through it), so each manifest must exist for Bun's
# workspace resolution and each package's source for compilation.
COPY packages/domain/package.json packages/domain/
COPY packages/pg/package.json packages/pg/
COPY packages/process/package.json packages/process/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./apps/knowledge
COPY apps/knowledge/ apps/knowledge/
COPY packages/domain/ packages/domain/
COPY packages/pg/ packages/pg/
COPY packages/process/ packages/process/
RUN bun --cwd apps/knowledge run build

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
WORKDIR /app
# git: ingest clones knowledge sources; ca-certificates serves https.
# sqlite3: personal-publish reads the iMessage database copied onto the NAS.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates sqlite3 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build --chmod=0555 /src/apps/knowledge/dist/knowledge /usr/local/bin/knowledge
USER 1000:1000
EXPOSE 3000 3100
CMD ["/usr/local/bin/knowledge", "retrieval"]
