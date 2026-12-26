FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build

WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY deploy/email-classifier/package.json deploy/email-classifier/
COPY packages/process/package.json packages/process/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter ./deploy/email-classifier
COPY deploy/email-classifier/src/gateway/ deploy/email-classifier/src/gateway/
RUN bun run --cwd deploy/email-classifier build

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
WORKDIR /app
ENV NODE_ENV=production
RUN groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home --no-log-init node
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /src/deploy/email-classifier/dist/gateway ./gateway
USER node
EXPOSE 8080
CMD ["/app/gateway"]
