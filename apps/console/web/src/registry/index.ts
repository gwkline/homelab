// The app's one composition point for bindings: every page module
// exports its route piece, its nav entry and its component; the routes
// union lives in routes.ts (the leaf), the children and the nav compose here.
import { Component } from "effect/ui";

import { EventsNav } from "../events/events-route.ts";
import { IssuesNav } from "../issues/issues-route.ts";
import { JobsNav } from "../jobs/jobs-route.ts";
import { MachinesNav } from "../machines/machines-route.ts";
import type { MachineSavedFilter } from "../machines/saved-filter-decode.ts";
import { NamespacesNav } from "../namespaces/namespaces-route.ts";
import { OverviewNav } from "../overview/overview-route.ts";
import { PersonalNav } from "../personal/personal-route.ts";
import { PhotosNav } from "../photos/photos-route.ts";
import { PodsNav } from "../pods/pods-route.ts";
import { ServicesNav } from "../services/services-route.ts";
import { StorageNav } from "../storage/storage-route.ts";
import { TrainingNav } from "../training/training-route.ts";
import { UptimeNav } from "../uptime/uptime-route.ts";
import { WorkloadsNav } from "../workloads/workloads-route.ts";
import type { NavEntry } from "./page.ts";
import { AppRoute } from "./routes.ts";

const BoardPage = Component.lazy("BoardPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../board/board-page.ts").then((module) => module.BoardPage)
);
const AskPage = Component.lazy("Ask", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../ask/ask-page.ts").then((module) => module.AskPageLive)
);
const ExecutorPage = Component.lazy("Executor", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../executor/executor-page.ts").then(
    (module) => module.ExecutorPageLive
  )
);
const OverviewPage = Component.lazy("Overview", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../overview/overview-page.ts").then(
    (module) => module.OverviewPageLive
  )
);
// Spelled out rather than imported so the build can drop the gallery chunk.
const Gallery =
  import.meta.env.DEV || import.meta.env.VITE_CONSOLE_GALLERY === "true"
    ? Component.lazy("Gallery", () =>
        // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
        import("../gallery/route.ts").then((module) => module.GalleryLive)
      )
    : undefined;
const MachinesPage = Component.lazy("Machines", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../machines/machines-page.ts").then(
    (module) => module.MachinesPageLive
  )
);
const MachineDetailPage = Component.lazy("MachineDetail", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../machines/machine-page.ts").then((module) => module.MachinePageLive)
);
const IssuesPage = Component.lazy("Issues", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../issues/issues-page.ts").then((module) => module.IssuesPageLive)
);
const JobsPage = Component.lazy("Jobs", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../jobs/jobs-page.ts").then((module) => module.JobsPageLive)
);
const KnowledgePage = Component.lazy("Knowledge", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../knowledge/knowledge-page.ts").then(
    (module) => module.KnowledgePageLive
  )
);
const ActivityPage = Component.lazy("Activity", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../events/activity-page.ts").then((module) => module.ActivityPageLive)
);
const NamespacesPage = Component.lazy("Namespaces", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../namespaces/namespaces-page.ts").then(
    (module) => module.NamespacesPageLive
  )
);
const Pods = Component.lazy("Pods", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../pods/pods-page.ts").then((module) => module.PodsPageLive)
);
const AppsPage = Component.lazy("Apps", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../workloads/workloads-page.ts").then((module) => module.AppsPageLive)
);
const Services = Component.lazy("ServicesPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../services/services-page.ts").then(
    (module) => module.ServicesPageLive
  )
);
const Storage = Component.lazy("StoragePage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../storage/storage-page.ts").then((module) => module.StoragePageLive)
);
const Uptime = Component.lazy("UptimePage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../uptime/uptime-page.ts").then((module) => module.UptimePageLive)
);

const Photos = Component.lazy("PhotosPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../photos/photos-page.ts").then((module) => module.PhotosPageLive)
);

const Personal = Component.lazy("PersonalPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../personal/personal-page.ts").then((module) => module.PersonalPage)
);

const PersonalTasks = Component.lazy("PersonalTasksPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../personal/tasks-page.ts").then((module) => module.PersonalTasksPage)
);

const PersonalTracker = Component.lazy("PersonalTrackerPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../personal/tracker-page.ts").then(
    (module) => module.PersonalTrackerPage
  )
);

const Training = Component.lazy("TrainingPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../training/training-page.ts").then(
    (module) => module.TrainingPageLive
  )
);

const machineDetail = (route: AppRoute) =>
  route._tag === "Machine" &&
  Component.child(MachineDetailPage, {
    key: route.params.name,
    props: { machine: route.params.name },
  });

const machineList = (
  route: AppRoute,
  savedFilters: readonly MachineSavedFilter[]
) =>
  (route._tag === "Machines" || route._tag === "Machine") &&
  Component.child(MachinesPage, { props: { route, savedFilters } });

const uptimeChild = (route: AppRoute) =>
  route._tag === "Uptime" && Component.child(Uptime, { props: { route } });

const personalChildren = (route: AppRoute) => ({
  personal: route._tag === "Personal" && Component.child(Personal, {}),
  personalTasks:
    route._tag === "PersonalTasks" && Component.child(PersonalTasks, {}),
  personalTracker:
    route._tag === "PersonalTracker" && Component.child(PersonalTracker, {}),
});

const groupedChildren = (route: AppRoute) => ({
  activity:
    (route._tag === "Events" || route._tag === "Logs") &&
    Component.child(ActivityPage, { props: { route } }),
  apps:
    (route._tag === "Workloads" ||
      route._tag === "T3Code" ||
      route._tag === "Hermes") &&
    Component.child(AppsPage, { props: { route } }),
  training: route._tag === "Training" && Component.child(Training, {}),
});

const boardChild = (route: AppRoute) =>
  route._tag === "Board" && Component.child(BoardPage, {});

const galleryChild = (route: AppRoute) =>
  Gallery !== undefined &&
  route._tag === "Gallery" &&
  Component.child(Gallery, {});

// The conversation stays mounted independently of the panel route.
export const childrenOf = (
  route: AppRoute,
  savedFilters: readonly MachineSavedFilter[]
) => ({
  ...groupedChildren(route),
  ...personalChildren(route),
  ask: Component.child(AskPage, {}),
  board: boardChild(route),
  detail: machineDetail(route),
  executor: route._tag === "Executor" && Component.child(ExecutorPage, {}),
  gallery: galleryChild(route),
  issues:
    route._tag === "Issues" &&
    Component.child(IssuesPage, { props: { route } }),
  jobs:
    (route._tag === "Jobs" || route._tag === "Job") &&
    Component.child(JobsPage, { props: { route } }),
  knowledge: route._tag === "Knowledge" && Component.child(KnowledgePage, {}),
  list: machineList(route, savedFilters),
  ns:
    route._tag.startsWith("Namespace") &&
    Component.child(NamespacesPage, { props: { route } }),
  overview:
    route._tag === "Overview" &&
    Component.child(OverviewPage, { props: { title: "Overview" } }),
  photos:
    route._tag === "Photos" &&
    Component.child(Photos, {
      // Each album or view is its own page state; filtering is not.
      key: route.search.album ?? route.search.view ?? "timeline",
      props: { route },
    }),
  pods:
    (route._tag === "Pods" || route._tag === "Pod") &&
    Component.child(Pods, {
      key:
        route._tag === "Pod"
          ? `${route.params.namespace}/${route.params.name}`
          : "list",
      props: { route },
    }),
  services:
    (route._tag === "Services" || route._tag === "Service") &&
    Component.child(Services, {
      key:
        route._tag === "Service"
          ? `${route.params.namespace}/${route.params.name}`
          : "list",
      props: { route },
    }),
  storage:
    route._tag === "Storage" && Component.child(Storage, { props: { route } }),
  uptime: uptimeChild(route),
});

// The sidebar, in display order: grouped, one entry per page that
// lists itself. Each leaf names its route tag; the href comes from the
// union member, which is where the router prints paths.
export const navEntries: readonly NavEntry[] = [
  { ...OverviewNav, href: () => AppRoute.Overview.href() },
  { ...UptimeNav, href: () => AppRoute.Uptime.href() },
  { ...PhotosNav, href: () => AppRoute.Photos.href() },
  { ...PersonalNav, href: () => AppRoute.Personal.href() },
  {
    active: (route) => route._tag === "Board",
    group: "Home",
    href: () => AppRoute.Board.href(),
    icon: "messageSquare",
    label: "Agent board",
  },
  {
    ...WorkloadsNav,
    href: () => AppRoute.Workloads.href({ params: { "*": "" } }),
  },
  { ...StorageNav, href: () => AppRoute.Storage.href() },
  {
    ...JobsNav,
    href: () => AppRoute.Jobs.href(),
  },
  {
    ...EventsNav,
    href: () => AppRoute.Events.href(),
  },
  { ...IssuesNav, href: () => AppRoute.Issues.href() },
  { ...TrainingNav, href: () => AppRoute.Training.href() },
  {
    ...MachinesNav,
    href: () => AppRoute.Machines.href(),
  },
  {
    ...ServicesNav,
    href: () => AppRoute.Services.href(),
  },
  { ...PodsNav, href: () => AppRoute.Pods.href() },
  {
    ...NamespacesNav,
    href: () => AppRoute.Namespaces.href(),
  },
];
