// The app's route union, composed from each page module's route piece.
// This module imports only the defs — it is the leaf every page and the
// bindings can depend on, so no cycle can reach it.
import { Route } from "effect/ui";

import { AskRoute } from "../ask/ask-route.ts";
import { EventsRoute } from "../events/events-route.ts";
import { ExecutorRoute } from "../executor/executor-route.ts";
import { GalleryRoute } from "../gallery/route-file.ts";
import { HermesRoute } from "../hermes/hermes-route.ts";
import { IssuesRoute } from "../issues/issues-route.ts";
import { JobRoute, JobsRoute } from "../jobs/jobs-route.ts";
import { KnowledgeRoute } from "../knowledge/knowledge-route.ts";
import { LogsRoute } from "../logs/logs-route.ts";
import { MachineRoute } from "../machines/machine-route.ts";
import { MachinesRoute } from "../machines/machines-route.ts";
import {
  NamespaceRoute,
  NamespacesRoute,
} from "../namespaces/namespaces-route.ts";
import { OverviewRoute } from "../overview/overview-route.ts";
import {
  PersonalRoute,
  PersonalTasksRoute,
  PersonalTrackerRoute,
} from "../personal/personal-route.ts";
import { PhotosRoute } from "../photos/photos-route.ts";
import { PodRoute, PodsRoute } from "../pods/pods-route.ts";
import { ServiceRoute, ServicesRoute } from "../services/services-route.ts";
import { StorageRoute } from "../storage/storage-route.ts";
import { T3CodeRoute } from "../t3code/t3code-route.ts";
import { TrainingRoute } from "../training/training-route.ts";
import { UptimeRoute } from "../uptime/uptime-route.ts";
import { WorkloadsRoute } from "../workloads/workloads-route.ts";

// The 404 catch-all stays last — Route.union tries members in order.
// oxlint-disable-next-line sort-keys -- route order is semantic here
export const AppRoute = Route.union({
  Ask: AskRoute,
  Board: Route.make("/board"),
  Gallery: GalleryRoute,
  Hermes: HermesRoute,
  Issues: IssuesRoute,
  Knowledge: KnowledgeRoute,
  Jobs: JobsRoute,
  Job: JobRoute,
  Events: EventsRoute,
  Logs: LogsRoute,
  Machine: MachineRoute,
  Machines: MachinesRoute,
  Models: Route.make("/models"),
  Namespace: NamespaceRoute,
  Namespaces: NamespacesRoute,
  Overview: OverviewRoute,
  Pod: PodRoute,
  Pods: PodsRoute,
  Storage: StorageRoute,
  Workloads: WorkloadsRoute,
  Service: ServiceRoute,
  Services: ServicesRoute,
  T3Code: T3CodeRoute,
  Training: TrainingRoute,
  Uptime: UptimeRoute,
  Photos: PhotosRoute,
  Executor: ExecutorRoute,
  Personal: PersonalRoute,
  PersonalTasks: PersonalTasksRoute,
  PersonalTracker: PersonalTrackerRoute,
  NotFound: Route.make("/*", {}),
});
export type AppRoute = typeof AppRoute.Type;
