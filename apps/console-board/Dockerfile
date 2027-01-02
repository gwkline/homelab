FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun
FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/console-board/package.json apps/console-board/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  bun install --frozen-lockfile --production --ignore-scripts --filter ./apps/console-board
COPY apps/console-board/ apps/console-board/
ENV NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node", "apps/console-board/main.ts"]
