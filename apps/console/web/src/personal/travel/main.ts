import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { BrowserHost } from "effect/ui/html";

import { travelAccess } from "./access.ts";
import { TravelPage } from "./page.ts";

import "@homelab/design/fonts.css";
import "@homelab/design/tokens.css";
import "@homelab/design/base.css";
import "./travel.css";

const refusals = {
  denied: "Not available. This page is disabled or you are not its owner.",
  unavailable: "Access check unavailable. Nothing was loaded. Reload to retry.",
};

const start = (container: Element) =>
  Effect.gen(function* () {
    const access = yield* travelAccess(
      `${location.origin}/api/personal-travel/access`
    ).pipe(Effect.provide(FetchHttpClient.layer));
    if (access !== "manual") {
      container.textContent = refusals[access];
      return yield* Effect.void;
    }
    container.textContent = "";
    return yield* Layer.launch(
      Layer.unwrap(Effect.succeed(BrowserHost.mount(TravelPage, {}, container)))
    );
  });

const root = document.querySelector("#app");
if (root !== null) {
  Effect.runFork(start(root));
}
