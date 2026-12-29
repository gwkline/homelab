import type { CredentialSync } from "@homelab/api/external-secrets";
import type { PodsWatch } from "@homelab/api/machines";

import { hasCredentialIncident } from "../credentials/credential-sync.ts";
import type { Reading } from "../data/reading.ts";
import { issueKindsOf } from "../issues/issues-data.ts";
import { AppRoute } from "../registry/routes.ts";

export const isChatRoute = (route: { readonly _tag: string }) =>
  route._tag === "Ask" || route._tag === "Models";

export const workspaceLayouts = ["Panel", "Split", "Chat"] as const;
export type WorkspaceLayout = (typeof workspaceLayouts)[number];

export const workspaceLayoutOf = (chatOpen: boolean, fullChat: boolean) => {
  if (fullChat) {
    return "Chat";
  }
  return chatOpen ? "Split" : "Panel";
};

export const selectWorkspaceLayout = (layout: WorkspaceLayout) => ({
  chatOpen: layout !== "Panel",
  fullChat: layout === "Chat",
  narrowChat: layout === "Chat",
});

export const sameRoute = (left: AppRoute, right: AppRoute) =>
  left._tag === right._tag && AppRoute.print(left) === AppRoute.print(right);

export const panelLocationOf = (
  location: { readonly route: { readonly _tag: string }; readonly url: string },
  previous = AppRoute.Overview.href()
) => (isChatRoute(location.route) ? previous : location.url.split("#", 1)[0]);

export const panelRouteOf = (route: AppRoute, previous?: AppRoute): AppRoute =>
  isChatRoute(route) ? (previous ?? AppRoute.Overview({})) : route;

export const showIssuesInNav = (
  route: AppRoute,
  reading: Reading<PodsWatch>,
  credentials?: Reading<CredentialSync>
) =>
  route._tag === "Issues" ||
  (credentials !== undefined && hasCredentialIncident(credentials)) ||
  (reading.data !== null &&
    reading.data.lastUpdatedAt !== null &&
    reading.data.pods.some((pod) => issueKindsOf(pod).length > 0));
