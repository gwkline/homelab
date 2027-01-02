import type { CredentialSync } from "@homelab/api/external-secrets";
import type { PodsWatch } from "@homelab/api/machines";
import type { AsyncResult } from "effect/reactivity";

import { WatchCredentialSync } from "../credentials/credential-sync-queries.ts";
import { readCredentialSync } from "../credentials/credential-sync.ts";
import { readStream } from "../data/reading.ts";
import { WatchPods } from "../pods/queries.ts";
import type { AppRoute } from "../registry/routes.ts";
import { showIssuesInNav } from "./workspace-state.ts";

export const navQueries = {
  credentials: { args: () => ({}), query: WatchCredentialSync },
  pods: { args: () => ({}), query: WatchPods },
};

export const navEntriesFor = <Entry extends { readonly label: string }>(
  entries: readonly Entry[],
  route: AppRoute,
  queries: {
    readonly credentials: AsyncResult.AsyncResult<CredentialSync, unknown>;
    readonly pods: AsyncResult.AsyncResult<PodsWatch, unknown>;
  }
) =>
  showIssuesInNav(
    route,
    readStream(queries.pods),
    readCredentialSync(queries.credentials)
  )
    ? entries
    : entries.filter((entry) => entry.label !== "Issues");
