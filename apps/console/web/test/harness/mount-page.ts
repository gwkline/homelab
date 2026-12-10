// The page-test harness (SP-19): mount any page on Effect UI's
// TestHost with the client services a test provides, settle, and
// read the rendered text — a page test in under a second, no browser.
// The harness never knows a scenario: it mounts a component and
// provides layers; wiring a scenario's data into the fake clients is
// the test's own job, from the module that owns the fixture world.
import { Effect, Layer } from "effect";
import type { Component } from "effect/ui";
import { TestHost, TestQuery } from "effect/ui/testing";

export interface MountOptions<Clients> {
  // The client services the page's queries resolve through — a fake
  // per boundary, built by the test from its chosen scenario.
  readonly clients: Layer.Layer<Clients>;
  readonly page: Component.Any;
  readonly props: unknown;
}

// One page mounted, settled, and read: the rendered text of a page
// whose real query wiring ran against the provided fakes. The
// clients layer and the test host are provided here, so the caller
// owes nothing — and a crashed root or failed child surfaces, never
// silently passing.
export const mountPage = <Clients>(options: MountOptions<Clients>) =>
  Effect.gen(function* () {
    // The component's requirements are the client services the caller
    // provides; the cast carries them instead of erasing them, so the
    // effect honestly requires exactly what it must be given.
    const root = yield* TestHost.mount(
      options.page as never as Component.Members<
        string,
        never,
        never,
        never,
        never,
        Clients,
        never,
        never
      >,
      options.props as never
    );
    yield* TestHost.settle;
    return root.text();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(options.clients, TestHost.layer(), TestQuery.layer())
    )
  );
