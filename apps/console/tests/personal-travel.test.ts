import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { Locator, TestHost } from "effect/ui/testing";
import { assert } from "vitest";

import { personalTravelRoutes } from "../server/src/personal/travel-route.ts";
import { TravelPage } from "../web/src/personal/travel/page.ts";

const status = (env: Record<string, string>, login?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      `${dir}/users`,
      "owner=owner@example.invalid\nother=other@example.invalid\n"
    );
    const web = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          personalTravelRoutes.pipe(
            HttpRouter.provideRequest(NodeFileSystem.layer),
            Layer.provide(NodeHttpServer.layerHttpServices),
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnvRecord({
                  CONSOLE_AUTH_DIR: dir,
                  CONSOLE_TRUST_TAILNET_LOGIN: "true",
                  ...env,
                })
              )
            )
          ),
          { disableLogger: true }
        )
      ),
      (handler) => Effect.promise(() => handler.dispose())
    );
    const response = yield* Effect.promise(() =>
      web.handler(
        new Request("http://console.invalid/api/personal-travel/access", {
          headers: {
            host: "console.invalid",
            "sec-fetch-site": "same-origin",
            ...(login === undefined ? {} : { "tailscale-user-login": login }),
          },
        })
      )
    );
    assert.strictEqual(
      response.headers.get("cache-control"),
      "no-store, private"
    );
    return response.status;
  }).pipe(Effect.provide(NodeFileSystem.layer));

const owner = { CONSOLE_PERSONAL_OWNER: "owner" };

it.effect("admits only the configured owner", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* status(owner, "owner@example.invalid"), 200);
    assert.strictEqual(yield* status(owner, "other@example.invalid"), 403);
    assert.strictEqual(yield* status(owner), 403);
    assert.strictEqual(yield* status({}, "owner@example.invalid"), 403);
  })
);

it.effect("reviews a proposal by hand from a private empty page", () =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(TravelPage, {});
    const control = (name: string, value: string, event = "input") =>
      Effect.gen(function* () {
        Locator.fire(
          Locator.get(root.container, Locator.attr("id", name)),
          event,
          { checked: false, value }
        );
        yield* TestHost.settle;
      });
    const submit = (section: string) =>
      Effect.gen(function* () {
        const region = Locator.get(
          root.container,
          Locator.attr("aria-label", section)
        );
        Locator.fire(Locator.get(region, Locator.tag("form")), "submit", {
          entries: [],
        });
        yield* TestHost.settle;
      });
    const press = (label: string) =>
      Effect.gen(function* () {
        const button = Locator.all(root.container, Locator.tag("button")).find(
          (node) => Locator.textOf(node) === label
        );
        assert.isDefined(button, label);
        if (button) {
          Locator.fire(button, "click");
        }
        yield* TestHost.settle;
      });

    assert.include(root.text(), "No preparation items");
    assert.include(root.text(), "No document references");
    assert.include(root.text(), "No commitments");

    yield* control("departure.local", "2030-03-10T18:00");
    yield* control("departure.zone", "Asia/Tokyo", "change");
    yield* control("return.local", "2030-03-20T12:00");
    yield* control("return.zone", "America/Los_Angeles", "change");
    yield* submit("Trip dates");
    yield* control("item.title", "Check passport");
    yield* control("item.lead", "14");
    yield* submit("Preparation checklist");
    Locator.fire(
      Locator.get(root.container, Locator.attr("type", "checkbox")),
      "change",
      { checked: true, value: "on" }
    );
    yield* TestHost.settle;
    assert.strictEqual(
      Locator.textOf(
        Locator.get(root.container, Locator.className("checkbox-label"))
      ),
      "Check passport"
    );
    yield* press("Propose commitment: Check passport");
    assert.include(root.text(), "Proposed, not yet a commitment");
    assert.include(root.text(), "This proposal has no evidence");
    yield* press("Reject: Check passport");
    assert.include(root.text(), "Check passport: Rejected");

    yield* control("reference.group", "Identity");
    yield* control("reference.ref", "doc:passport-a");
    yield* control("reference.expires", "2030-03-15");
    yield* submit("Document references");
    assert.include(root.text(), "Expires during the trip");
    yield* control("evidence.item-1", "reference-1", "change");
    yield* press("Propose commitment: Check passport");
    yield* press("Accept: Check passport");
    assert.include(root.text(), "Check passport: Confirmed");
    assert.include(root.text(), "Due 2030-02-24");
    yield* press("Cancel commitment: Check passport");
    assert.include(root.text(), "Check passport: Cancelled");

    // The earlier pick is still drafted when its evidence is revoked.
    yield* press("Revoke: doc:passport-a");
    yield* press("Propose commitment: Check passport");
    assert.include(root.text(), "Check passport: Proposed");
    assert.include(root.text(), "Evidence: none");
  }).pipe(Effect.provide(TestHost.layer()))
);
