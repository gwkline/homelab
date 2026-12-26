import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { embedderRoutes } from "../src/app.ts";
import { EmbedderConfigTest } from "../src/config.ts";
import type { EmbedderConfig, EmbedderSettings } from "../src/config.ts";
import type { EmbedderService } from "../src/embed.ts";
import type { Logger } from "../src/log.ts";

export const openApp = <E>(
  logger: Logger,
  embedder: Layer.Layer<EmbedderService, E, EmbedderConfig>,
  config: Partial<EmbedderSettings> = {}
) => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    embedderRoutes(logger).pipe(
      Layer.provide(embedder),
      Layer.provide(EmbedderConfigTest(config)),
      Layer.provide(HttpServer.layerServices)
    ),
    { disableLogger: true }
  );
  return {
    dispose,
    request: (path: string, init?: RequestInit) =>
      handler(new Request(new URL(path, "http://localhost"), init)),
  };
};
