import { Layer } from "effect";

import { personalTasksRoutes } from "./tasks-route.ts";
import { personalTrackerRoutes } from "./tracker-route.ts";

export const personalRecordRoutes = Layer.mergeAll(
  personalTasksRoutes(),
  personalTrackerRoutes()
);
