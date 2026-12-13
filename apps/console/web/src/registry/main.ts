import { Effect } from "effect";

export const loadGallery = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../gallery/route.ts")),
      (module) => module.GalleryLive
    )
  );
