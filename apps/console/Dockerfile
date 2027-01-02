FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages/api/package.json packages/api/
COPY packages/design/package.json packages/design/
COPY packages/domain/package.json packages/domain/
COPY packages/k8s/package.json packages/k8s/
COPY packages/pg/package.json packages/pg/
COPY models/factory/package.json models/factory/
COPY packages/personal-tasks/package.json packages/personal-tasks/
COPY packages/personal-tracker/package.json packages/personal-tracker/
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
COPY packages/pg/ packages/pg/
COPY models/factory/src/ models/factory/src/
COPY packages/personal-tasks/src/ packages/personal-tasks/src/
COPY packages/personal-tracker/src/ packages/personal-tracker/src/
COPY packages/telemetry/ packages/telemetry/
COPY packages/victoriametrics/ packages/victoriametrics/
COPY apps/console/ apps/console/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  npm --prefix apps/console run build

FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
WORKDIR /app
ENV NODE_ENV=production \
    CONSOLE_WEB_DIST=/app/web
COPY --from=build /src/apps/console/server/dist/console-server ./console-server
COPY --from=build /src/apps/console/web/dist ./web
USER 1000:1000
EXPOSE 8788
ENTRYPOINT ["/app/console-server"]
