import type { PaletteCommand } from "@homelab/design/CommandPalette";

import { galleryEnabled } from "../gallery/enabled.ts";
import { AppRoute } from "../registry/routes.ts";

type MachineIndex = readonly { readonly name: string }[] | undefined;
type NamespaceIndex = readonly { readonly name: string }[] | undefined;
type PodIndex =
  | readonly { readonly namespace: string; readonly name: string }[]
  | undefined;

let previousMachines: MachineIndex;
let previousPods: PodIndex;
let previousNamespaces: NamespaceIndex;
let previousCommands: readonly PaletteCommand[] | undefined;

const collectionRouteOfCommand: Record<string, () => AppRoute> = {
  "route:ask": () => AppRoute.Ask({}),
  "route:board": () => AppRoute.Board({}),
  "route:events": () => AppRoute.Events({}),
  "route:gallery": () => AppRoute.Gallery({}),
  "route:hermes": () => AppRoute.Hermes({}),
  "route:issues": () => AppRoute.Issues({}),
  "route:jobs": () => AppRoute.Jobs({}),
  "route:knowledge": () => AppRoute.Knowledge({}),
  "route:logs": () => AppRoute.Logs({}),
  "route:machines": () => AppRoute.Machines({}),
  "route:namespaces": () => AppRoute.Namespaces({}),
  "route:overview": () => AppRoute.Overview({}),
  "route:photos": () => AppRoute.Photos({}),
  "route:pods": () => AppRoute.Pods({}),
  "route:services": () => AppRoute.Services({}),
  "route:storage": () => AppRoute.Storage({}),
  "route:t3code": () => AppRoute.T3Code({}),
  "route:training": () => AppRoute.Training({}),
  "route:uptime": () => AppRoute.Uptime({}),
  "route:workloads": () => AppRoute.Workloads({ params: { "*": "" } }),
};

export const routeOfCommand = (id: string) => {
  const collectionRoute = collectionRouteOfCommand[id];
  if (collectionRoute !== undefined) {
    return collectionRoute();
  }
  if (id.startsWith("namespace:")) {
    return AppRoute.Namespace({
      params: { namespace: id.slice("namespace:".length) },
    });
  }
  if (id.startsWith("pod:")) {
    const [namespace, name] = id.slice("pod:".length).split("/");
    if (namespace !== undefined && name !== undefined) {
      return AppRoute.Pod({ params: { name, namespace } });
    }
  }
  if (id.startsWith("machine:")) {
    return AppRoute.Machine({ params: { name: id.slice("machine:".length) } });
  }
};

export const commandListOf = (
  machines: MachineIndex,
  pods: PodIndex,
  namespaces?: NamespaceIndex
): readonly PaletteCommand[] => {
  if (
    previousCommands !== undefined &&
    machines === previousMachines &&
    pods === previousPods &&
    namespaces === previousNamespaces
  ) {
    return previousCommands;
  }
  const commands: readonly PaletteCommand[] = [
    { id: "route:overview", section: "Navigate", title: "Overview" },
    {
      id: "route:uptime",
      keywords: ["slo", "availability", "status"],
      section: "Navigate",
      title: "Uptime",
    },
    {
      id: "route:board",
      keywords: ["agents", "tasks", "hermes", "t3code", "vercel"],
      section: "Navigate",
      title: "Agent board",
    },
    {
      id: "route:ask",
      keywords: ["ask the homelab", "assistant", "models", "gavin voice"],
      section: "Navigate",
      title: "Chat",
    },
    {
      id: "route:photos",
      keywords: ["immich", "albums", "pictures"],
      section: "Navigate",
      title: "Photos",
    },
    { id: "route:machines", section: "Navigate", title: "Machines" },
    ...(galleryEnabled
      ? [{ id: "route:gallery", section: "Navigate", title: "Design Gallery" }]
      : []),
    {
      id: "route:workloads",
      keywords: ["workloads", "deployments"],
      section: "Navigate",
      title: "Apps",
    },
    {
      id: "route:t3code",
      keywords: ["t3code", "t3-code", "coding", "agent", "runtime"],
      section: "Navigate",
      title: "Apps: T3 Code",
    },
    {
      id: "route:hermes",
      keywords: ["agent", "task", "run"],
      section: "Navigate",
      title: "Apps: Hermes",
    },
    {
      id: "route:issues",
      keywords: ["pod issues", "unhealthy"],
      section: "Navigate",
      title: "Issues",
    },
    {
      id: "route:jobs",
      keywords: ["jobs", "cronjob", "cronjobs"],
      section: "Navigate",
      title: "Automations",
    },
    {
      id: "route:services",
      keywords: ["services", "networking"],
      section: "Navigate",
      title: "Network",
    },
    {
      id: "route:events",
      keywords: ["events", "timeline", "kubernetes"],
      section: "Navigate",
      title: "Activity",
    },
    {
      id: "route:logs",
      keywords: ["loki", "logging", "log search"],
      section: "Navigate",
      title: "Activity: Live logs",
    },
    {
      id: "route:knowledge",
      keywords: ["reference", "docs", "search"],
      section: "Navigate",
      title: "Knowledge",
    },
    {
      id: "route:training",
      keywords: ["model", "eval", "labeling", "feedback", "voice", "email"],
      section: "Navigate",
      title: "Training",
    },
    {
      id: "route:storage",
      keywords: ["volume", "claim", "disk"],
      section: "Navigate",
      title: "Storage",
    },
    {
      id: "route:namespaces",
      keywords: ["namespace", "kubernetes"],
      section: "Navigate",
      title: "Namespaces",
    },
    {
      id: "route:pods",
      keywords: ["kubernetes", "workloads"],
      section: "Navigate",
      title: "Pods",
    },
    ...(machines ?? [])
      .toSorted((left, right) => left.name.localeCompare(right.name))
      .map((machine) => ({
        id: `machine:${machine.name}`,
        keywords: ["machine", "node", "server", "detail"],
        section: "Machines",
        title: machine.name,
      })),
    ...(namespaces ?? [])
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((namespace) => ({
        id: `namespace:${namespace.name}`,
        keywords: ["namespace", "kubernetes", namespace.name],
        section: "Namespaces",
        title: `Namespace: ${namespace.name}`,
      })),
    ...[
      ...new Set(
        (namespaces === undefined
          ? (pods ?? []).map((pod) => ({ name: pod.namespace }))
          : []
        ).map((ns) => ns.name)
      ),
    ]
      .toSorted()
      .map((namespace) => ({
        id: `namespace:${namespace}`,
        keywords: ["namespace", "kubernetes", namespace],
        section: "Namespaces",
        title: `Namespace: ${namespace}`,
      })),
    ...(pods ?? [])
      .toSorted((left, right) =>
        `${left.namespace}/${left.name}`.localeCompare(
          `${right.namespace}/${right.name}`
        )
      )
      .map((pod) => ({
        id: `pod:${pod.namespace}/${pod.name}`,
        keywords: ["pod", "kubernetes", pod.namespace, pod.name],
        section: "Pods",
        title: `Pod: ${pod.namespace}/${pod.name}`,
      })),
  ];
  previousMachines = machines;
  previousPods = pods;
  previousNamespaces = namespaces;
  previousCommands = commands;
  return commands;
};
