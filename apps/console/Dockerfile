FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY . .
# The root lockfile owns the workspace dependencies and Vite build tools.
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund
RUN npm --prefix apps/console run build:web

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app/apps/console
ENV NODE_ENV=production \
    CONSOLE_WEB_DIST=/app/apps/console/web/dist
# Workspace exports point to TypeScript source, including nested dependencies.
COPY --from=build /src/package.json /app/package.json
COPY --from=build /src/node_modules /app/node_modules
COPY --from=build /src/packages /app/packages
COPY --from=build /src/apps/console/package.json ./package.json
COPY --from=build /src/apps/console/server ./server
COPY --from=build /src/apps/console/web/dist ./web/dist
USER node
EXPOSE 8788
CMD ["node", "--experimental-strip-types", "server/src/main.ts"]
