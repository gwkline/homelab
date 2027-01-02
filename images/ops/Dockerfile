FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build
ARG TARGETARCH
WORKDIR /src
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/process/package.json packages/process/
COPY tools/apps-iac/package.json tools/apps-iac/
# Bun needs the manifest of every workspace these depend on, directly or not.
COPY tools/bootstrap-iac/package.json tools/bootstrap-iac/
COPY tools/host-ops/package.json tools/host-ops/
COPY deploy/image-policy/package.json deploy/image-policy/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./ --filter ./packages/process --filter ./tools/apps-iac
COPY packages/domain/src/ packages/domain/src/
COPY packages/process/src/ packages/process/src/
COPY tools/apps-iac/src/deployer.ts tools/apps-iac/src/deployer-boundary.ts tools/apps-iac/src/objects.ts tools/apps-iac/src/
COPY deploy/deployer/src/ deploy/deployer/src/
COPY tools/workspace/src/ tools/workspace/src/
COPY tools/fetch-pinned/src/ tools/fetch-pinned/src/
COPY images/ops/compile-deploy.mjs images/ops/
RUN case "$TARGETARCH" in \
      amd64) target=bun-linux-x64-musl ;; \
      arm64) target=bun-linux-arm64-musl ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    bun images/ops/compile-deploy.mjs "$target" & deploy_pid=$!; \
    bun build --compile --target="$target" deploy/deployer/src/rollback.ts --outfile=/out/rollback & rollback_pid=$!; \
    bun build --compile --target="$target" tools/workspace/src/run-job.ts --outfile=/out/run-job & run_job_pid=$!; \
    bun build --compile --target="$target" tools/fetch-pinned/src/main.ts --outfile=/out/fetch-pinned & fetch_pinned_pid=$!; \
    status=0; \
    for pid in "$deploy_pid" "$rollback_pid" "$run_job_pid" "$fetch_pinned_pid"; do \
      wait "$pid" || status=$?; \
    done; \
    exit "$status"

# Temporary alternate commands for the seven-target rollout. Never replace
# the default commands in the build stage or fetch source at build time.
FROM build AS hermes-hold
ARG TARGETARCH
COPY images/ops/hermes-hold/ /hold/
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) target=bun-linux-x64-musl ;; \
      arm64) target=bun-linux-arm64-musl ;; \
      *) exit 1 ;; \
    esac; \
    for f in /hold/deploy/deployer/src/*.ts.snapshot /hold/tools/apps-iac/src/*.ts.snapshot; do \
      rel="${f#/hold/}"; cp "$f" "${rel%.snapshot}"; \
    done; \
    sha256sum -c /hold/SHA256SUMS; \
    mv /out /standard; mkdir /out; \
    bun images/ops/compile-deploy.mjs "$target"; \
    bun build --compile --target="$target" deploy/deployer/src/rollback.ts --outfile=/out/rollback

# Utility image: the deployer CronJob and one-off Jobs (tools/new-job/src/main.ts,
# tools/egress-smoke). Shell tools, kubectl, and node/npm for the probe
# and repo commands those Jobs run; no compilers, browsers or agent CLIs.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

RUN apk add --no-cache ca-certificates curl git jq libstdc++ nodejs npm

RUN --mount=type=bind,from=build,source=/out/fetch-pinned,target=/tmp/fetch-pinned \
  /tmp/fetch-pinned install kubectl

COPY --from=build /out/run-job /usr/local/bin/run-job
COPY --from=build /out/deploy /out/rollback /usr/local/lib/deployer/
COPY --from=hermes-hold /out/deploy /out/rollback /usr/local/lib/hermes-hold/

# uid 1000, the runAsUser of every pod that runs this image. Its home is /tmp,
# the one writable path those pods mount (git config, kubectl's cache).
RUN addgroup -g 1000 ops && adduser -D -H -h /tmp -G ops -u 1000 ops
USER 1000:1000

ENV DATA_DIR=/data
ENTRYPOINT ["/usr/local/bin/run-job"]
