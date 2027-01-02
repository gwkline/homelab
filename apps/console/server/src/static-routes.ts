import nodePath from "node:path";

import { NodeHttpServer } from "@effect/platform-node";
import { Config, Effect, FileSystem, Layer } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerResponse } from "effect/http";
import type { HttpServerRequest } from "effect/http";

import { contentTypeOf } from "./assets.ts";

// Serve built assets and route misses through the client index.
export const staticRoutes = Layer.unwrap(
  Effect.map(
    Config.String("CONSOLE_WEB_DIST").pipe(Config.withDefault("web/dist")),
    (root) =>
      HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          const serve = (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const requested = new URL(request.url, "http://fixture").pathname;
              // Normalize inside the dist root: a request can never
              // climb out of the asset directory it is served from.
              const within = nodePath.posix
                .normalize(requested)
                .replace(/^\.\./u, "");
              const file = nodePath.posix.join(root, within);
              // Files answer as themselves; directories and misses
              // fall back to the index so client routes resolve, and a
              // read failure of even the index is an honest 404.
              const stats = yield* Effect.orElseSucceed(
                fs.stat(file),
                () => null
              );
              const asset = requested.startsWith("/assets/");
              if (asset && stats?.type !== "File") {
                return HttpServerResponse.text("Asset not found", {
                  status: 404,
                });
              }
              const asFile =
                stats !== null && stats.type === "File"
                  ? file
                  : nodePath.posix.join(root, "index.html");
              const body = yield* Effect.orElseSucceed(
                fs.readFile(asFile),
                () => null
              );
              if (body === null) {
                return HttpServerResponse.text("not found").pipe(
                  HttpServerResponse.setStatus(404)
                );
              }
              return HttpServerResponse.uint8Array(body, {
                contentType: contentTypeOf(asFile),
                headers: {
                  "cache-control": asset
                    ? "public, max-age=31536000, immutable"
                    : "no-cache",
                },
              });
            });
          const compress = HttpMiddleware.compression({ algorithms: ["gzip"] });
          yield* router.add("GET", "/*", (request) => compress(serve(request)));
        })
      ).pipe(HttpRouter.provideRequest(NodeHttpServer.layerHttpServices))
  )
);
