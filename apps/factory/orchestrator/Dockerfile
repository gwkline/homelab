# Factory orchestrator and Effect reclaimer.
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

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq python3 openssh-client \
  && rm -rf /var/lib/apt/lists/*
RUN ln -s /usr/bin/git /usr/local/bin/git

COPY apps/shared/install-kubectl.sh /usr/local/lib/install-kubectl.sh
RUN sh /usr/local/lib/install-kubectl.sh
COPY apps/shared/install-gh.sh /usr/local/lib/install-gh.sh
RUN sh /usr/local/lib/install-gh.sh

# Shared factory shell library and label list (apps/factory/lib).
COPY apps/factory/lib/factory.sh apps/factory/lib/labels.json /usr/local/lib/factory/
WORKDIR /orch
COPY --from=reclaimer-build /usr/local/bin/node /usr/local/bin/node
COPY --from=reclaimer-build /reclaimer.mjs /orch/reclaimer.mjs
COPY apps/factory/orchestrator/run.sh apps/factory/orchestrator/marker.sh apps/factory/orchestrator/knowledge-context.sh apps/factory/orchestrator/run-reclaimer.sh apps/factory/orchestrator/worker-job.jq /orch/
RUN chmod +x /orch/run.sh /orch/knowledge-context.sh /orch/run-reclaimer.sh
# The pods' runAsUser; the slim base has no user to name.
USER 1000:1000
ENTRYPOINT ["/orch/run.sh"]
