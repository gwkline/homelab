import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { embedderRoutes } from "../src/app.ts";
import type { EmbedderDeps } from "../src/app.ts";

export const openApp = (deps: EmbedderDeps) => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    embedderRoutes(deps).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true }
  );
  return {
    dispose,
    request: (path: string, init?: RequestInit) =>
      handler(new Request(new URL(path, "http://localhost"), init)),
  };
};
