# knowledge-embedder: OpenAI-compatible /embeddings sidecar for the knowledge
# services, serving BAAI/bge-small-en-v1.5 (384-d, fp32 ONNX) in-process.
# The model is baked in at a pinned revision, so the pod needs no egress and
# a rollout cannot change the model without changing this file.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun

# The upstream files are only reachable at build time; the pinned revision
# makes the image reproducible and keeps the pod off the network.
FROM bun AS model
WORKDIR /src
ENV MODEL_REV=ea104dacec62c0de699686887e3f920caeb4f3e3 \
    MODEL_REPO=Xenova/bge-small-en-v1.5
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p model/onnx \
  && for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json; do \
       curl -fsSL "https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REV}/${f}" -o "model/${f}"; \
     done \
  && curl -fsSL "https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REV}/onnx/model.onnx" \
       -o "model/onnx/model.onnx" \
  && chmod -R a=rX model

FROM bun AS build
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY apps/knowledge-embedder/package.json apps/knowledge-embedder/
# --ignore-scripts keeps onnxruntime-node's postinstall from pulling the CUDA
# execution-provider libraries from NuGet: dead weight in a CPU-only sidecar,
# and a network dependency that once 301'd mid-build. The npm package already
# bundles the CPU binding for every platform.
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --filter ./apps/knowledge-embedder
COPY apps/knowledge-embedder/ apps/knowledge-embedder/
RUN bun --cwd apps/knowledge-embedder run build

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
WORKDIR /app
ENV NODE_ENV=production
COPY --from=model /src/model ./model
# @huggingface/transformers is the one package the bundle cannot inline: its
# native ONNX Runtime and sharp bindings are resolved at runtime.
COPY package.json bun.lock bunfig.toml ./
COPY apps/knowledge-embedder/package.json apps/knowledge-embedder/
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --production --filter ./apps/knowledge-embedder \
  # The executable embeds Effect. The server build of Transformers uses
  # the native Linux bindings, not the separate browser WASM package.
  && rm -rf \
       node_modules/effect \
       node_modules/onnxruntime-node/bin/napi-v6/darwin \
       node_modules/onnxruntime-node/bin/napi-v6/win32 \
       node_modules/onnxruntime-web
COPY --from=build --chmod=0555 /src/apps/knowledge-embedder/dist/knowledge-embedder /usr/local/bin/knowledge-embedder
USER 1000:1000
EXPOSE 8080
CMD ["/usr/local/bin/knowledge-embedder"]
