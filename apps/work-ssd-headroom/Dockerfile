FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY apps/work-ssd-headroom/package.json apps/work-ssd-headroom/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter ./apps/work-ssd-headroom
COPY apps/work-ssd-headroom/src/ apps/work-ssd-headroom/src/
RUN bun build --target=node --outfile=/monitor.mjs apps/work-ssd-headroom/src/main.ts

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
COPY --from=build /monitor.mjs ./monitor.mjs
USER 1000:1000
ENTRYPOINT ["node", "/app/monitor.mjs"]
