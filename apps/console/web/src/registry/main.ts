import { Effect } from "effect";

export const loadGallery = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../gallery/route.ts")),
      (module) => module.GalleryLive
    )
  );

export const loadWorkloads = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../workloads/workloads-page.ts")),
      (module) => module.WorkloadsPageLive
    )
  );

export const loadPods = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../pods/pods-page.ts")),
      (module) => module.PodsPageLive
    )
  );
