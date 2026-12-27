FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build

WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY apps/write-like-gavin/package.json apps/write-like-gavin/
COPY packages/domain/package.json packages/domain/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter ./apps/write-like-gavin
COPY packages/domain/src/ packages/domain/src/
COPY apps/write-like-gavin/src/ apps/write-like-gavin/src/
RUN bun run --cwd apps/write-like-gavin build

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
WORKDIR /app
RUN groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home --no-log-init node
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /src/apps/write-like-gavin/dist/write-like-gavin ./write-like-gavin
USER node
ENTRYPOINT ["/app/write-like-gavin"]
