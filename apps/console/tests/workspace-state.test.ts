import { expect, it } from "vitest";

import { AppRoute } from "../web/src/registry/routes.ts";
import {
  commandListOf,
  routeOfCommand,
} from "../web/src/shell/command-index.ts";
import { panelRouteOf } from "../web/src/shell/workspace-state.ts";

it("keeps the current Console panel when switching Chat views", () => {
  const storage = AppRoute.Storage({ search: { namespace: "sandbox" } });
  expect(panelRouteOf(AppRoute.Ask({}), storage)).toBe(storage);
  expect(panelRouteOf(AppRoute.Models({}), storage)).toBe(storage);
  expect(panelRouteOf(AppRoute.Models({}))._tag).toBe("Overview");
  expect(panelRouteOf(AppRoute.Logs({}), storage)._tag).toBe("Logs");
  expect(
    panelRouteOf(AppRoute.NotFound({ params: { "*": "missing" } }), storage)
      ._tag
  ).toBe("NotFound");
});

it("preserves the routes of consolidated views in Console search", () => {
  const commands = commandListOf([], []);
  expect(commands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ title: "Chat" }),
      expect.objectContaining({ title: "Chat: Models" }),
      expect.objectContaining({ title: "Activity: Live logs" }),
      expect.objectContaining({ title: "Apps: T3 Code" }),
      expect.objectContaining({ title: "Apps: Hermes" }),
    ])
  );
  expect(routeOfCommand("route:models")?._tag).toBe("Models");
  expect(routeOfCommand("route:logs")?._tag).toBe("Logs");
  expect(routeOfCommand("route:hermes")?._tag).toBe("Hermes");
  expect(routeOfCommand("route:missing")).toBeUndefined();
});
