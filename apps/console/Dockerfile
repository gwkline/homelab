FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/api/ packages/api/
COPY packages/design/ packages/design/
COPY packages/domain/ packages/domain/
COPY packages/k8s/ packages/k8s/
COPY packages/telemetry/ packages/telemetry/
COPY packages/victoriametrics/ packages/victoriametrics/
RUN npm ci --include-workspace-root --workspaces --no-audit --no-fund
COPY apps/console/ apps/console/
ARG VITE_PANEL_ORIGIN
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
