import { photosApi, PhotosStatus } from "@homelab/api/photos";
import { Effect } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { load } from "./photos-load.ts";

export class ImmichStatus extends Query.Service<ImmichStatus>()(
  "photos/ImmichStatus",
  { persist: false, staleTime: "30 seconds", success: PhotosStatus }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        load(client, `${photosApi}/status`, PhotosStatus).pipe(
          Effect.match({
            onFailure: ({ state }): PhotosStatus => ({
              state: state === "denied" ? "denied" : "unreachable",
              tailnet: null,
            }),
            onSuccess: (status) => status,
          })
        )
    )
  );
}
