# Factory reviewer: GitHub-as-ledger poller, no model API.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS fetch-pinned-build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/process/package.json packages/process/
RUN npm ci -w packages/process --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      ca-certificates curl jq git python3 openssh-client \
  && rm -rf /var/lib/apt/lists/*

RUN --mount=type=bind,from=fetch-pinned-build,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install gh kubectl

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

# Shared Factory lifecycle labels.
COPY apps/factory/lib/labels.json /usr/local/lib/factory/
WORKDIR /reviewer
COPY apps/factory/reviewer/run-reviewer.sh /reviewer/run-reviewer.sh
COPY apps/factory/reviewer/run-sweeper.sh /reviewer/run-sweeper.sh
COPY apps/factory/medic/run-medic.sh /reviewer/run-medic.sh
RUN ln -s /app/apps/factory/reviewer/run-sweeper.ts /reviewer/run-sweeper.ts \
  && chmod +x /reviewer/run-reviewer.sh /reviewer/run-sweeper.sh /reviewer/run-medic.sh
USER 1000:1000
ENTRYPOINT ["node", "/app/apps/factory/reviewer/reviewer.ts"]
