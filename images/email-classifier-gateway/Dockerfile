FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY deploy/email-classifier/package.json deploy/email-classifier/
COPY packages/process/package.json packages/process/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./deploy/email-classifier
COPY deploy/email-classifier/src/gateway/ deploy/email-classifier/src/gateway/
RUN npm run build -w deploy/email-classifier

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=1000:1000 /src/deploy/email-classifier/dist/gateway.js ./dist/gateway.js
USER node
EXPOSE 8080
CMD ["node", "dist/gateway.js"]
