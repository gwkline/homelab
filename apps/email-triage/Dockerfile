# Email triage: deterministic Gmail classify -> guarded auto-archive.
# TypeScript runs directly via type stripping (the collector pattern);
# the image installs the workspace's declared deps and needs nothing else.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/email-triage/package.json apps/email-triage/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter ./apps/email-triage
COPY apps/email-triage/tsconfig.json apps/email-triage/
COPY apps/email-triage/src/ apps/email-triage/src/
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node", "--experimental-strip-types", "/app/apps/email-triage/src/main.ts"]
