# Factory orchestrator: Effect tick with kubectl, gh and git.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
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
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/factory/orchestrator/package.json apps/factory/orchestrator/
COPY packages/domain/package.json packages/domain/
COPY packages/process/package.json packages/process/
RUN npm ci -w apps/factory/orchestrator --omit=dev --no-audit --no-fund && npm cache clean --force
COPY packages/domain/src/ packages/domain/src/
COPY packages/process/src/ packages/process/src/
COPY apps/factory/orchestrator/commands.ts apps/factory/orchestrator/ledger.ts apps/factory/orchestrator/publish.ts apps/factory/orchestrator/tick.ts apps/factory/orchestrator/worker.ts apps/factory/orchestrator/worker-job.ts apps/factory/orchestrator/knowledge-context.sh apps/factory/orchestrator/
COPY apps/factory/orchestrator/run-reclaimer.sh /orch/
ENV HOME=/home/nonroot
USER 1000:1000
ENTRYPOINT ["node", "/app/apps/factory/orchestrator/tick.ts"]
