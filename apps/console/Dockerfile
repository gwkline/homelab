FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages/api/package.json packages/api/
COPY packages/design/package.json packages/design/
COPY packages/domain/package.json packages/domain/
COPY packages/k8s/package.json packages/k8s/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/victoriametrics/package.json packages/victoriametrics/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/api/ packages/api/
COPY packages/design/ packages/design/
COPY packages/domain/ packages/domain/
COPY packages/k8s/ packages/k8s/
COPY packages/telemetry/ packages/telemetry/
COPY packages/victoriametrics/ packages/victoriametrics/
COPY apps/console/ apps/console/
RUN npm --prefix apps/console run build

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
ENV NODE_ENV=production \
    CONSOLE_WEB_DIST=/app/web
COPY --from=build /src/apps/console/server/dist/main.mjs ./server.mjs
COPY --from=build /src/apps/console/web/dist ./web
USER node
EXPOSE 8788
CMD ["node", "server.mjs"]
