import type { DevTool } from "@homelab/domain/devtool";
import { Effect, Layer } from "effect";

import { DEV_TOOLS } from "./catalogue.ts";
import { DevTools } from "./devtools.ts";
import { devToolsError } from "./errors.ts";
import { evaluateTools } from "./evaluate.ts";
import type {
  DevToolsSource,
  PodView,
  ProbeResult,
  ServiceView,
} from "./source.ts";

// What a test wants the cluster to look like. Services are keyed
// "namespace/name" like the API path they came from; probes are keyed the
// same way so a test never has to spell a DNS name.
export interface FakeDevTools {
  readonly catalogue?: readonly DevTool[];
  readonly pods: readonly PodView[];
  readonly probes: Readonly<Record<string, ProbeResult>>;
  readonly services: Readonly<Record<string, ServiceView>>;
  readonly tailnet: string | null;
}

// The same evaluation the live layer runs, over memory instead of sockets.
// A service the fixture did not declare is a not-found, exactly like the
// API's 404, so the unconfigured path is exercised without a server.
export const fakeSource = (fixture: FakeDevTools): DevToolsSource => ({
  getService: (name, namespace) => {
    const service = fixture.services[`${namespace}/${name}`];
    return service === undefined
      ? Effect.fail(
          devToolsError(
            "not-found",
            `service ${namespace}/${name} is not deployed`,
            404
          )
        )
      : Effect.succeed(service);
  },
  listPods: Effect.succeed(fixture.pods),
  probe: (probe) => {
    const scripted = fixture.probes[`${probe.namespace}/${probe.service}`];
    return Effect.succeed(
      scripted ?? { kind: "network", reason: "fixture: no probe scripted" }
    );
  },
});

// The test layer: the same snapshot shapes the live layer answers.
export const DevToolsFake = (fixture: FakeDevTools): Layer.Layer<DevTools> =>
  Layer.succeed(DevTools)(
    DevTools.of({
      snapshot: Effect.map(
        evaluateTools(
          fixture.catalogue ?? DEV_TOOLS,
          fakeSource(fixture),
          fixture.tailnet
        ),
        (tools) => ({
          tailnet: {
            configured: fixture.tailnet !== null,
            name: fixture.tailnet,
          },
          tools,
        })
      ),
    })
  );

// The degraded layer: the catalogue cannot be read at all. Callers show the
// error state instead of an empty list, which would look like "no tools".
export const DevToolsDown: Layer.Layer<DevTools> = Layer.succeed(DevTools)(
  DevTools.of({
    snapshot: Effect.fail(
      devToolsError("network", "fixture: dev tools are unavailable")
    ),
  })
);
