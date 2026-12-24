// The app's one composition point for bindings: every page module
// exports its route piece, its nav entry and its component; the routes
// union lives in routes.ts (the leaf), the children and the nav compose
// here. Adding a page is: create its folder, register its pieces — the
// union, the children record, and the nav array. app.ts composes the
// shell from what these modules export and never changes again.
import { Component } from "effect/ui";

import { AskNav } from "../ask/ask-route.ts";
import { EventsNav } from "../events/events-route.ts";
import { HermesNav } from "../hermes/hermes-route.ts";
import { IssuesNav } from "../issues/issues-route.ts";
import { JobsNav } from "../jobs/jobs-route.ts";
import { KnowledgeNav } from "../knowledge/knowledge-route.ts";
import { LogsNav } from "../logs/logs-route.ts";
import { MachinesNav } from "../machines/machines-route.ts";
import type { MachineSavedFilter } from "../machines/saved-filter-decode.ts";
import { ModelsNav } from "../models/models-route.ts";
import { NamespacesNav } from "../namespaces/namespaces-route.ts";
import { OverviewPageLive } from "../overview/overview-page.ts";
import { OverviewNav } from "../overview/overview-route.ts";
import { PodsNav } from "../pods/pods-route.ts";
import { ServicesNav } from "../services/services-route.ts";
import { StorageNav } from "../storage/storage-route.ts";
import { T3CodeNav } from "../t3code/t3code-route.ts";
import { UptimeNav } from "../uptime/uptime-route.ts";
import { WorkloadsNav } from "../workloads/workloads-route.ts";
import type { NavEntry } from "./page.ts";
import { AppRoute } from "./routes.ts";

const AskPage = Component.lazy("Ask", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../ask/ask-page.ts").then((module) => module.AskPageLive)
);
const Gallery = Component.lazy("Gallery", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../gallery/route.ts").then((module) => module.GalleryLive)
);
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
const LogsPage = Component.lazy("Logs", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../logs/logs-page.ts").then((module) => module.LogsPageLive)
);
const ModelsPage = Component.lazy("Models", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../models/models-page.ts").then((module) => module.ModelsPageLive)
);
const EventsPage = Component.lazy("Events", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../events/events-page.ts").then((module) => module.EventsPageLive)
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
const Workloads = Component.lazy("Workloads", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../workloads/workloads-page.ts").then(
    (module) => module.WorkloadsPageLive
  )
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
const T3Code = Component.lazy("T3CodePage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../t3code/t3code-page.ts").then((module) => module.T3CodePageLive)
);
const Uptime = Component.lazy("UptimePage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../uptime/uptime-page.ts").then((module) => module.UptimePageLive)
);
const Hermes = Component.lazy("HermesPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../hermes/hermes-page.ts").then((module) => module.HermesPageLive)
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

const t3CodeChild = (route: AppRoute) =>
  route._tag === "T3Code" && Component.child(T3Code, {});

const hermesChild = (route: AppRoute) =>
  route._tag === "Hermes" && Component.child(Hermes, {});

const logsChild = (route: AppRoute) =>
  route._tag === "Logs" && Component.child(LogsPage, {});

const modelsChild = (route: AppRoute) =>
  route._tag === "Models" && Component.child(ModelsPage, {});

const askChild = (route: AppRoute) =>
  route._tag === "Ask" && Component.child(AskPage, {});

const uptimeChild = (route: AppRoute) =>
  route._tag === "Uptime" && Component.child(Uptime, { props: { route } });

// The shell's children are mounted only when their routes are shown.
export const childrenOf = (
  route: AppRoute,
  savedFilters: readonly MachineSavedFilter[]
) => ({
  ask: askChild(route),
  detail: machineDetail(route),
  events:
    route._tag === "Events" &&
    Component.child(EventsPage, { props: { route } }),
  gallery: route._tag === "Gallery" && Component.child(Gallery, {}),
  hermes: hermesChild(route),
  issues:
    route._tag === "Issues" &&
    Component.child(IssuesPage, { props: { route } }),
  jobs:
    (route._tag === "Jobs" || route._tag === "Job") &&
    Component.child(JobsPage, { props: { route } }),
  knowledge: route._tag === "Knowledge" && Component.child(KnowledgePage, {}),
  list: machineList(route, savedFilters),
  logs: logsChild(route),
  models: modelsChild(route),
  ns:
    route._tag.startsWith("Namespace") &&
    Component.child(NamespacesPage, { props: { route } }),
  overview: Component.child(OverviewPageLive, {
    props: { title: "Overview" },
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
  t3code: t3CodeChild(route),
  uptime: uptimeChild(route),
  workloads:
    route._tag === "Workloads" &&
    Component.child(Workloads, {
      key: route.params["*"],
      props: { route },
    }),
});

// The sidebar, in display order: grouped, one entry per page that
// lists itself. Each leaf names its route tag; the href comes from the
// union member, which is where the router prints paths.
export const navEntries: readonly NavEntry[] = [
  { ...OverviewNav, href: () => AppRoute.Overview.href() },
  { ...UptimeNav, href: () => AppRoute.Uptime.href() },
  { ...AskNav, href: () => AppRoute.Ask.href() },
  {
    ...WorkloadsNav,
    href: () => AppRoute.Workloads.href({ params: { "*": "" } }),
  },
  { ...T3CodeNav, href: () => AppRoute.T3Code.href() },
  { ...HermesNav, href: () => AppRoute.Hermes.href() },
  {
    ...JobsNav,
    href: () => AppRoute.Jobs.href(),
  },
  {
    ...EventsNav,
    href: () => AppRoute.Events.href(),
  },
  { ...IssuesNav, href: () => AppRoute.Issues.href() },
  { ...LogsNav, href: () => AppRoute.Logs.href() },
  { ...KnowledgeNav, href: () => AppRoute.Knowledge.href() },
  { ...ModelsNav, href: () => AppRoute.Models.href() },
  {
    ...MachinesNav,
    href: () => AppRoute.Machines.href(),
  },
  {
    ...ServicesNav,
    href: () => AppRoute.Services.href(),
  },
  {
    ...StorageNav,
    href: () => AppRoute.Storage.href(),
  },
  { ...PodsNav, href: () => AppRoute.Pods.href() },
  {
    ...NamespacesNav,
    href: () => AppRoute.Namespaces.href(),
  },
];
