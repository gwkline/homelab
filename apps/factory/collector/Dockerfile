# Factory collector: admits open GitHub issues as factory Runs. TypeScript
# runs directly via type stripping; the Effect ports gave it a real
# dependency, so the image installs the workspace's declared deps.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
# token-service.ts keeps its repo-relative path so the collector's
# ../github-app/token-service.ts import resolves the same in-image and in CI.
COPY package.json package-lock.json ./
COPY apps/factory/collector/package.json apps/factory/collector/
RUN npm ci -w apps/factory/collector --omit=dev --no-audit --no-fund && npm cache clean --force
COPY apps/factory/collector/tsconfig.json apps/factory/collector/config.ts apps/factory/collector/github-client.ts apps/factory/collector/github-errors.ts apps/factory/collector/run-collector.ts /app/apps/factory/collector/
COPY apps/factory/github-app/token-service.ts /app/apps/factory/github-app/token-service.ts
COPY apps/factory/lib/labels.json /app/apps/factory/lib/labels.json
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node", "--experimental-strip-types", "/app/apps/factory/collector/run-collector.ts"]
