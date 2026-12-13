// The page-test harness (SP-19): mount any page on Effect UI's
// TestHost with the client services a test provides, settle, and
// read the rendered text — a page test in under a second, no browser.
// The harness never knows a scenario: it mounts a component and
// provides layers; wiring a scenario's data into the fake clients is
// the test's own job, from the module that owns the fixture world.
import { Effect, Layer } from "effect";
import type { Component, View } from "effect/ui";
import { TestHost, TestQuery } from "effect/ui/testing";

// The page as the harness accepts it: a component whose requirements
// are exactly the client services the caller provides. Every type
// parameter is inferred from the page the test passes — Props from
// the props, Model, messages, events and view from the component,
// Clients from its requirements.
export interface MountOptions<
  Props,
  Model,
  Msg,
  Events,
  Clients,
  V extends View.Elements,
  L,
> {
  // The client services the page's queries resolve through — a fake
  // per boundary, built by the test from its chosen scenario.
  readonly clients: Layer.Layer<Clients>;
  readonly page: Component.Members<
    string,
    Props,
    Model,
    Msg,
    Events,
    Clients,
    V,
    L
  >;
  readonly props: Component.PropsInput<Props, never, never>;
}

// One page mounted, settled, and read: the rendered text of a page
// whose real query wiring ran against the provided fakes. The
// clients layer and the test host are provided here, so the caller
// owes nothing — and a crashed root or failed child surfaces, never
// silently passing.
export const mountPage = <
  Props,
  Model,
  Msg,
  Events,
  Clients,
  V extends View.Elements,
  L,
>(
  options: MountOptions<Props, Model, Msg, Events, Clients, V, L>
) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(options.page, options.props);
    yield* TestHost.settle;
    return root.text();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(options.clients, TestHost.layer(), TestQuery.layer())
    )
  );
