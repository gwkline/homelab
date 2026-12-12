# Knowledge services, one image: dist/ingest.js (queue, worker, git sync;
# port 3100) and dist/retrieval.js (hybrid search; port 3000). Each Deployment
# picks its entrypoint with `command`.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/knowledge/package.json apps/knowledge/
# The build bundles the TS source of @homelab/domain, @homelab/pg and
# @homelab/process (the ingest entry's git plumbing runs its child
# processes through it), so each manifest must exist for npm ci's
# workspace resolution and each package's source for esbuild.
COPY packages/domain/package.json packages/domain/
COPY packages/pg/package.json packages/pg/
COPY packages/process/package.json packages/process/
RUN npm ci -w apps/knowledge --no-audit --no-fund
COPY apps/knowledge/ apps/knowledge/
COPY packages/domain/ packages/domain/
COPY packages/pg/ packages/pg/
COPY packages/process/ packages/process/
RUN npm run build -w apps/knowledge

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
# git: ingest clones knowledge sources; ca-certificates serves https.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
# The bundles inline everything except pg (native-optional), the package's
# only runtime dependency, so this installs pg and nothing else.
COPY package.json package-lock.json ./
COPY apps/knowledge/package.json apps/knowledge/
# The declared @homelab workspace dependencies must have their
# manifests present for npm ci's workspace resolution; the bundles
# inline their source, so only pg truly installs at runtime.
COPY packages/domain/package.json packages/domain/
COPY packages/pg/package.json packages/pg/
COPY packages/process/package.json packages/process/
RUN npm ci -w apps/knowledge --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build --chown=1000:1000 --chmod=0555 /src/apps/knowledge/dist ./dist
USER node
EXPOSE 3000 3100
CMD ["node", "dist/retrieval.js"]
