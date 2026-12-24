FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS deployer
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/process/package.json packages/process/
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --include-workspace-root --workspace packages/process --no-audit --no-fund \
    && npm cache clean --force
COPY packages/process/ packages/process/
COPY deploy/deployer/src/ deploy/deployer/src/
RUN ./node_modules/.bin/esbuild deploy/deployer/src/deploy.ts deploy/deployer/src/rollback.ts \
    --bundle --platform=node --target=node24 --format=esm --out-extension:.js=.mjs --outdir=/out
COPY tools/workspace/src/ tools/workspace/src/
RUN ./node_modules/.bin/esbuild tools/workspace/src/run-job.ts \
    --bundle --platform=node --target=node24 --format=esm --banner:js='#!/usr/bin/env node' --outfile=/run-job

# Utility image: the deployer CronJob and one-off Jobs (tools/new-job/src/main.ts,
# tools/egress-smoke). Shell tools, kubectl, and node/npm for the probe
# and repo commands those Jobs run; no compilers, browsers or agent CLIs.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

RUN apk add --no-cache ca-certificates curl git jq nodejs npm

COPY apps/shared/install-kubectl.sh /usr/local/lib/install-kubectl.sh
RUN sh /usr/local/lib/install-kubectl.sh

COPY --from=deployer --chmod=755 /run-job /usr/local/bin/run-job
COPY --from=deployer /out/ /usr/local/lib/deployer/

# uid 1000, the runAsUser of every pod that runs this image. Its home is /tmp,
# the one writable path those pods mount (git config, kubectl's cache).
RUN addgroup -g 1000 ops && adduser -D -H -h /tmp -G ops -u 1000 ops
USER 1000:1000

ENV DATA_DIR=/data
ENTRYPOINT ["/usr/local/bin/run-job"]
