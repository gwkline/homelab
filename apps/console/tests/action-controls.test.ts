import { it } from "@effect/vitest";
import type { ConsoleAction } from "@homelab/api/actions";
import { Effect, Layer } from "effect";
import { Locator, TestHost, TestQuery } from "effect/ui/testing";
import { assert } from "vitest";

import { actionLabels } from "../web/src/action-choices.ts";
import { ActionControlsView } from "../web/src/action-controls.ts";
import { CanExecuteActions } from "../web/src/can-execute-actions.ts";
import { ExecuteAction } from "../web/src/execute-action.ts";

const target = { name: "my-app", namespace: "agents", uid: "a-b" };
const scale: ConsoleAction = {
  _tag: "Scale",
  confirmation: true,
  kind: "Deployment",
  replicas: 1,
  target,
};
const deletion: ConsoleAction = {
  _tag: "DeletePod",
  confirmation: true,
  target,
};

it.effect.each([scale, deletion])(
  "requires and submits the typed name for $_tag",
  (action) => {
    const submitted: ConsoleAction[] = [];
    const label = actionLabels[action._tag];
    return Effect.gen(function* () {
      const root = yield* TestHost.mount(ActionControlsView, {
        actions: [],
        initial: action,
      });
      yield* TestHost.settle;
      if (action._tag === "Scale") {
        Locator.fire(root.get(Locator.attr("id", "action-replicas")), "input", {
          checked: false,
          value: "0",
        });
        yield* TestHost.settle;
      }
      const confirm = () =>
        root.get(
          Locator.and(
            Locator.tag("button"),
            Locator.text(label, { exact: true })
          )
        );
      const nameField = () =>
        root.get(Locator.attr("id", "action-confirm-name"));
      assert.equal(confirm().attrs?.disabled, "");
      Locator.fire(nameField(), "input", { checked: false, value: "my-app " });
      yield* TestHost.settle;
      assert.equal(confirm().attrs?.disabled, "");
      Locator.fire(nameField(), "input", {
        checked: false,
        value: target.name,
      });
      yield* TestHost.settle;
      assert.equal(nameField().props?.value, target.name);
      assert.isUndefined(confirm().attrs?.disabled);
      Locator.fire(confirm(), "click");
      yield* TestHost.settle;
      const expected =
        action._tag === "Scale" ? { ...action, replicas: 0 } : action;
      assert.deepEqual(submitted, [{ ...expected, confirmation: target.name }]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          TestQuery.layer(),
          CanExecuteActions.toLayer(() => Effect.succeed(true)),
          ExecuteAction.toLayer(({ action: request }) =>
            Effect.sync(() => {
              submitted.push(request);
              return {
                action: request._tag,
                actor: "operator",
                at: "2026-12-22T00:00:00.000Z",
                id: "action-1",
                phase: "succeeded",
                target: request.target,
              };
            })
          )
        )
      )
    );
  }
);
