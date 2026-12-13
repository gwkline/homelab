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

export const loadServices = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../services/services-page.ts")),
      (module) => module.ServicesPageLive
    )
  );

export const loadStorage = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../storage/storage-page.ts")),
      (module) => module.StoragePageLive
    )
  );

export const loadIssues = () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../issues/issues-page.ts")),
      (module) => module.IssuesPageLive
    )
  );
