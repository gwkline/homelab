# Email triage: deterministic Gmail classify -> guarded auto-archive.
# TypeScript runs directly via type stripping (the collector pattern);
# the image installs the workspace's declared deps and needs nothing else.
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/email-triage/package.json apps/email-triage/
RUN npm ci -w apps/email-triage --omit=dev --no-audit --no-fund && npm cache clean --force
COPY apps/email-triage/tsconfig.json apps/email-triage/
COPY apps/email-triage/src/ apps/email-triage/src/
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node", "--experimental-strip-types", "/app/apps/email-triage/src/main.ts"]
