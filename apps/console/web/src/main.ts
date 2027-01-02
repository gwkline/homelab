// The browser entry: it resolves the saved theme before mount (the host
// takes it as a prop), wires the RPC client over the tailnet WebSocket,
// and provides the persistence layer that makes reloads render the last
// state instantly while the streams reopen.
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { Query, QueryPersistence, Router } from "effect/ui";
import { BrowserRouter, BrowserHost } from "effect/ui/html";

import { App } from "./app.ts";
import { MachinesClient } from "./client.ts";
import { CredentialSyncQueries } from "./credentials/credential-sync-queries.ts";
import { RpcWebSocketConstructor } from "./data/rpc-websocket.ts";
import { loadMachineSavedFilters } from "./machines/saved-filters.ts";
import { WatchMachinesLayer } from "./machines/watch-machines.ts";
import { PodsQueries } from "./pods/queries.ts";
import { AppRoute } from "./registry/routes.ts";

import "./styles.css";
import { restoreShellScroll } from "./shell/scroll.ts";
import { savedTheme } from "./theme.ts";

// Same-origin WebSocket; the tailnet ingress upgrades it.
const wsUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`
);

const Transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(wsUrl)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

const storage = KeyValueStore.layerStorage(() => localStorage);

const mount = (
  container: Element
): Effect.Effect<never, KeyValueStore.KeyValueStoreError> => {
  const Main = Layer.unwrap(
    Effect.gen(function* () {
      const initialTheme = yield* savedTheme;
      const initialSavedFilters = yield* loadMachineSavedFilters;
      const { route } = yield* Router.props(AppRoute);
      yield* restoreShellScroll(container);
      return BrowserHost.mount(
        App,
        { initialSavedFilters, initialTheme, route },
        container
      );
    })
  ).pipe(
    Layer.provide([
      BrowserRouter.layer({ routes: AppRoute }),
      // Shell and route queries share one client and the same watch entries.
      Layer.provideMerge(
        Layer.mergeAll(WatchMachinesLayer, PodsQueries, CredentialSyncQueries),
        MachinesClient.layer.pipe(Layer.provide(Transport))
      ),
      Query.layer().pipe(
        Layer.provide(
          QueryPersistence.layerKvs({ maxAge: "7 days", prefix: "console" })
        ),
        Layer.provide(storage)
      ),
      storage,
    ]),
    Layer.launch
  );
  return Main;
};

const root = document.querySelector("#app");
if (root === null) {
  document.body.textContent = "the console root element (#app) is missing";
} else {
  Effect.runFork(mount(root));
}
