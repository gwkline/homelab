import { expect, it } from "vitest";

import { AppRoute } from "../web/src/registry/routes.ts";
import {
  commandListOf,
  routeOfCommand,
} from "../web/src/shell/command-index.ts";
import {
  isChatRoute,
  panelLocationOf,
  panelRouteOf,
  sameRoute,
  selectWorkspaceLayout,
  workspaceLayoutOf,
} from "../web/src/shell/workspace-state.ts";

it("opens Chat from both the current and legacy deep links", () => {
  expect(isChatRoute(AppRoute.Overview({}))).toBe(false);
  expect(isChatRoute(AppRoute.Models({}))).toBe(true);
  expect(isChatRoute(AppRoute.Ask({}))).toBe(true);
});

it("selects each workspace layout directly", () => {
  expect(selectWorkspaceLayout("Chat")).toEqual({
    chatOpen: true,
    fullChat: true,
    narrowChat: true,
  });
  expect(selectWorkspaceLayout("Split")).toEqual({
    chatOpen: true,
    fullChat: false,
    narrowChat: false,
  });
  expect(selectWorkspaceLayout("Panel")).toEqual({
    chatOpen: false,
    fullChat: false,
    narrowChat: false,
  });
  expect(workspaceLayoutOf(true, true)).toBe("Chat");
  expect(workspaceLayoutOf(true, false)).toBe("Split");
  expect(workspaceLayoutOf(false, false)).toBe("Panel");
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
      expect.objectContaining({ title: "Activity: Live logs" }),
      expect.objectContaining({ title: "Apps: T3 Code" }),
      expect.objectContaining({ title: "Apps: Hermes" }),
    ])
  );
  expect(routeOfCommand("route:logs")?._tag).toBe("Logs");
  expect(routeOfCommand("route:hermes")?._tag).toBe("Hermes");
  expect(routeOfCommand("route:missing")).toBeUndefined();
});
