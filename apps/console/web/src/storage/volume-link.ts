import type { StorageVolume } from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";

// The history query and the collection share namespace and machine fields.
// Remember the original scope even if the reader opens a second volume.
export const volumeLink = (
  route: AppRoute,
  volume: Pick<StorageVolume, "claim" | "namespace">,
  node?: string,
  returnTo?: "volume-row"
) => {
  const search = route._tag === "Storage" ? route.search : {};
  return AppRoute.Storage.href({
    search: {
      ...search,
      backNamespace: search.claim ? search.backNamespace : search.namespace,
      backNode: search.claim ? search.backNode : search.node,
      claim: volume.claim,
      namespace: volume.namespace,
      node,
      returnTo,
    },
  });
};
