import type { PodsWatch } from "@homelab/api/machines";
import { Schema } from "effect";

import type { Reading } from "../data/reading.ts";
import { issueKindsOf } from "../issues/issues-data.ts";
import { AppRoute } from "../registry/routes.ts";

export const isChatRoute = (route: { readonly _tag: string }) =>
  route._tag === "Ask" || route._tag === "Models";

export const ChatTab = Schema.Literals(["chat", "models"]);

export const chatTabOf = (
  route: AppRoute,
  previous: typeof ChatTab.Type = "chat"
) => {
  if (route._tag === "Models") {
    return "models";
  }
  return route._tag === "Ask" ? "chat" : previous;
};

export const sameRoute = (left: AppRoute, right: AppRoute) =>
  left._tag === right._tag && AppRoute.print(left) === AppRoute.print(right);

export const panelLocationOf = (
  location: { readonly route: { readonly _tag: string }; readonly url: string },
  previous = AppRoute.Overview.href()
) => (isChatRoute(location.route) ? previous : location.url.split("#", 1)[0]);

export const panelRouteOf = (route: AppRoute, previous?: AppRoute): AppRoute =>
  isChatRoute(route) ? (previous ?? AppRoute.Overview({})) : route;

export const showIssuesInNav = (route: AppRoute, reading: Reading<PodsWatch>) =>
  route._tag === "Issues" ||
  (reading.data !== null &&
    reading.data.lastUpdatedAt !== null &&
    reading.data.pods.some((pod) => issueKindsOf(pod).length > 0));
