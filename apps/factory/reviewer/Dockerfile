# Factory reviewer: GitHub-as-ledger poller, no model API.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      ca-certificates curl jq git python3 openssh-client \
  && rm -rf /var/lib/apt/lists/*

COPY apps/shared/install-gh.sh /usr/local/lib/install-gh.sh
RUN sh /usr/local/lib/install-gh.sh
COPY apps/shared/install-kubectl.sh /usr/local/lib/install-kubectl.sh
RUN sh /usr/local/lib/install-kubectl.sh

WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/factory/medic/package.json apps/factory/medic/
COPY apps/factory/reviewer/package.json apps/factory/reviewer/
COPY packages/domain/package.json packages/domain/
COPY packages/process/package.json packages/process/
RUN npm ci -w apps/factory/medic -w apps/factory/reviewer --omit=dev --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force
COPY apps/factory/medic/main.ts apps/factory/medic/repair.ts apps/factory/medic/
COPY apps/factory/reviewer/reviewer.ts apps/factory/reviewer/run-sweeper.ts apps/factory/reviewer/sweeper.ts apps/factory/reviewer/
COPY packages/domain/src/factory-helpers.ts packages/domain/src/
COPY packages/process/src/ packages/process/src/

# Shared factory shell library and label list (apps/factory/lib).
COPY apps/factory/lib/factory.sh apps/factory/lib/labels.json /usr/local/lib/factory/
WORKDIR /reviewer
COPY apps/factory/reviewer/run-reviewer.sh /reviewer/run-reviewer.sh
COPY apps/factory/reviewer/run-sweeper.sh /reviewer/run-sweeper.sh
COPY apps/factory/medic/run-medic.sh /reviewer/run-medic.sh
RUN ln -s /app/apps/factory/reviewer/run-sweeper.ts /reviewer/run-sweeper.ts \
  && chmod +x /reviewer/run-reviewer.sh /reviewer/run-sweeper.sh /reviewer/run-medic.sh
USER 1000:1000
ENTRYPOINT ["node", "/app/apps/factory/reviewer/reviewer.ts"]
