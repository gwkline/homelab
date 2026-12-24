import type { PodsWatch } from "@homelab/api/machines";

import type { Reading } from "../data/reading.ts";
import { issueKindsOf } from "../issues/issues-data.ts";
import { AppRoute } from "../registry/routes.ts";

export const isChatRoute = (route: AppRoute) =>
  route._tag === "Ask" || route._tag === "Models";

export const panelRouteOf = (route: AppRoute, previous?: AppRoute): AppRoute =>
  isChatRoute(route) ? (previous ?? AppRoute.Overview({})) : route;

export const showIssuesInNav = (route: AppRoute, reading: Reading<PodsWatch>) =>
  route._tag === "Issues" ||
  (reading.data !== null &&
    reading.data.lastUpdatedAt !== null &&
    reading.data.pods.some((pod) => issueKindsOf(pod).length > 0));
