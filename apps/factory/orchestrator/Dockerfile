# Factory Effect tick, knowledge context and reclaimer.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS reclaimer-build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/process/package.json packages/process/
RUN npm ci --include-workspace-root -w packages/domain -w packages/process --no-audit --no-fund
COPY packages/domain/src/ packages/domain/src/
COPY packages/process/src/ packages/process/src/
COPY apps/factory/orchestrator/reclaimer.ts apps/factory/orchestrator/
RUN ./node_modules/.bin/esbuild apps/factory/orchestrator/reclaimer.ts \
  --bundle --platform=node --target=node24 --format=esm --outfile=/reclaimer.mjs
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq python3 openssh-client \
  && rm -rf /var/lib/apt/lists/*
RUN ln -s /usr/bin/git /usr/local/bin/git

RUN --mount=type=bind,from=reclaimer-build,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install kubectl gh

# Shared Factory lifecycle labels.
COPY apps/factory/lib/labels.json /usr/local/lib/factory/
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/factory/orchestrator/package.json apps/factory/orchestrator/
COPY packages/domain/package.json packages/domain/
COPY packages/process/package.json packages/process/
RUN npm ci -w apps/factory/orchestrator --omit=dev --no-audit --no-fund && npm cache clean --force
COPY packages/domain/src/ packages/domain/src/
COPY packages/process/src/ packages/process/src/
COPY apps/factory/orchestrator/commands.ts apps/factory/orchestrator/ledger.ts apps/factory/orchestrator/publish.ts apps/factory/orchestrator/tick.ts apps/factory/orchestrator/worker.ts apps/factory/orchestrator/worker-job.ts apps/factory/orchestrator/knowledge-context.sh apps/factory/orchestrator/knowledge-context.ts apps/factory/orchestrator/
COPY --from=reclaimer-build /reclaimer.mjs /orch/reclaimer.mjs
COPY --chmod=755 apps/factory/orchestrator/run-reclaimer.sh /orch/
RUN ln -s /app/apps/factory/orchestrator/knowledge-context.sh /orch/knowledge-context.sh \
  && ln -s /app/apps/factory/orchestrator/knowledge-context.ts /orch/knowledge-context.ts
ENV HOME=/home/nonroot
USER 1000:1000
ENTRYPOINT ["node", "/app/apps/factory/orchestrator/tick.ts"]
