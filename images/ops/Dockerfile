FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS deployer
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/process/package.json packages/process/
COPY tools/apps-iac/package.json tools/apps-iac/
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --include-workspace-root --workspace packages/process --workspace tools/apps-iac --no-audit --no-fund \
    && npm cache clean --force
COPY packages/process/ packages/process/
COPY tools/apps-iac/ tools/apps-iac/
COPY deploy/deployer/src/ deploy/deployer/src/
# Alchemy resolves its own runtime modules by package name.
RUN ./node_modules/.bin/esbuild deploy/deployer/src/deploy.ts deploy/deployer/src/rollback.ts \
    --bundle --packages=external --platform=node --target=node24 --format=esm --out-extension:.js=.mjs --outdir=/out
COPY tools/workspace/src/ tools/workspace/src/
RUN ./node_modules/.bin/esbuild tools/workspace/src/run-job.ts \
    --bundle --platform=node --target=node24 --format=esm --banner:js='#!/usr/bin/env node' --outfile=/run-job
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
RUN ./node_modules/.bin/esbuild tools/fetch-pinned/src/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=/fetch-pinned.mjs \
    && npm prune --omit=dev --workspace packages/process --workspace tools/apps-iac --ignore-scripts --no-audit --no-fund

# Utility image: the deployer CronJob and one-off Jobs (tools/new-job/src/main.ts,
# tools/egress-smoke). Shell tools, kubectl, and node/npm for the probe
# and repo commands those Jobs run; no compilers, browsers or agent CLIs.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

RUN apk add --no-cache ca-certificates curl git jq nodejs npm

RUN --mount=type=bind,from=deployer,source=/fetch-pinned.mjs,target=/tmp/fetch-pinned.mjs \
  node --use-env-proxy --use-system-ca /tmp/fetch-pinned.mjs install kubectl

COPY --from=deployer --chmod=755 /run-job /usr/local/bin/run-job
COPY --from=deployer /out/ /usr/local/lib/deployer/
COPY --from=deployer /src/node_modules/ /usr/local/lib/deployer/node_modules/
COPY --from=deployer /src/packages/process/ /usr/local/lib/deployer/packages/process/
COPY --from=deployer /src/tools/apps-iac/ /usr/local/lib/deployer/tools/apps-iac/

# uid 1000, the runAsUser of every pod that runs this image. Its home is /tmp,
# the one writable path those pods mount (git config, kubectl's cache).
RUN addgroup -g 1000 ops && adduser -D -H -h /tmp -G ops -u 1000 ops
USER 1000:1000

ENV DATA_DIR=/data
ENTRYPOINT ["/usr/local/bin/run-job"]
