import type { PaletteCommand } from "@homelab/design/CommandPalette";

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

export const routeOfCommand = (id: string) => {
  if (id === "route:overview") {
    return AppRoute.Overview({});
  }
  if (id === "route:machines") {
    return AppRoute.Machines({});
  }
  if (id === "route:gallery") {
    return AppRoute.Gallery({});
  }
  if (id === "route:pods") {
    return AppRoute.Pods({});
  }
  if (id === "route:workloads") {
    return AppRoute.Workloads({ params: { "*": "" } });
  }
  if (id === "route:namespaces") {
    return AppRoute.Namespaces({});
  }
  if (id === "route:storage") {
    return AppRoute.Storage({});
  }
  if (id === "route:issues") {
    return AppRoute.Issues({});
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
    { id: "route:machines", section: "Navigate", title: "Machines" },
    { id: "route:gallery", section: "Navigate", title: "Design Gallery" },
    { id: "route:workloads", section: "Navigate", title: "Workloads" },
    {
      id: "route:issues",
      title: "Issues",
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
