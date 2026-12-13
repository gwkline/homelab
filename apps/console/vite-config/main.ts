import { Config, ConfigProvider, Effect } from "effect";

import { normalizePanelOrigin } from "../panel-origin.ts";

export const makeViteConfig = () => {
  const config = Effect.gen(function* () {
    const panelOrigin = yield* Config.String("VITE_PANEL_ORIGIN").pipe(
      Config.withDefault("")
    );
    const normalizedOrigin = yield* normalizePanelOrigin(panelOrigin);
    return {
      build: { manifest: true, outDir: "dist" },
      define: {
        "import.meta.env.VITE_PANEL_ORIGIN": JSON.stringify(
          normalizedOrigin ?? ""
        ),
      },
      root: "web",
      server: {
        // The console server owns /rpc; vite proxies it during development.
        proxy: {
          "/rpc": { target: "http://localhost:8788", ws: true },
        },
      },
    };
  }).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv()
    )
  );

  return Effect.runSync(config);
};
