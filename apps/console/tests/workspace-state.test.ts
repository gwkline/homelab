import { expect, it } from "vitest";

import { AppRoute } from "../web/src/registry/routes.ts";
import {
  commandListOf,
  routeOfCommand,
} from "../web/src/shell/command-index.ts";
import {
  chatTabOf,
  panelLocationOf,
  panelRouteOf,
  sameRoute,
} from "../web/src/shell/workspace-state.ts";

it("selects the requested Chat deep link and keeps local tabs on panel routes", () => {
  const overview = AppRoute.Overview({});
  expect(chatTabOf(overview)).toBe("chat");
  expect(chatTabOf(AppRoute.Models({}))).toBe("models");
  expect(chatTabOf(overview, "models")).toBe("models");
  expect(chatTabOf(AppRoute.Ask({}), "models")).toBe("chat");
});

it("compares decoded routes and leaves the panel location unchanged for fragments and Chat links", () => {
  const overview = AppRoute.Overview({});
  const storage = AppRoute.Storage({ search: { namespace: "sandbox" } });
  const url = AppRoute.print(storage);
  expect(sameRoute(overview, AppRoute.Overview({}))).toBe(true);
  expect(sameRoute(storage, AppRoute.Storage({}))).toBe(false);
  expect(panelLocationOf({ route: storage, url: `${url}#main` })).toBe(url);
  expect(
    panelLocationOf({ route: AppRoute.Models({}), url: "/models" }, url)
  ).toBe(url);
  expect(panelLocationOf({ route: overview, url: "/" }, url)).toBe("/");
});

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
