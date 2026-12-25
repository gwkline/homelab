import { Data, Effect } from "effect";

import { manifests } from "../../../deploy/postgres/manifests.ts";
import type { TypedModule } from "./modules.ts";
import { kustomize, objectId } from "./objects.ts";

class PostgresManifestError extends Data.TaggedError("PostgresManifestError")<{
  readonly message: string;
}> {}

export const postgresModule = {
  objects: Effect.gen(function* postgresObjects() {
    const base = yield* kustomize("deploy/postgres/base");
    const pending = new Map(
      Object.values(manifests)
        .flat()
        .map((manifest) => [objectId(manifest), manifest])
    );
    const objects = base.map((object) => {
      const id = objectId(object);
      const manifest = pending.get(id);
      if (!manifest) {
        return object;
      }
      pending.delete(id);
      return {
        ...manifest,
        // Keep the labels applied by the local and shared Kustomize configuration.
        metadata: {
          ...manifest.metadata,
          ...("labels" in object.metadata && {
            labels: object.metadata.labels,
          }),
        },
      };
    });
    if (pending.size > 0) {
      return yield* new PostgresManifestError({
        message: `Postgres base is missing typed objects: ${[...pending.keys()].join(", ")}`,
      });
    }
    return objects;
  }),
} satisfies TypedModule<unknown, unknown>;
