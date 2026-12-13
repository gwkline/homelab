import type { Namespace } from "@homelab/domain/namespace";
import type { PodSummary } from "@homelab/domain/pod";

export type NamespaceRow = Namespace & {
  pods: number | null;
  services: number | null;
};
export const namespaceColumns = [
  "name",
  "phase",
  "labels",
  "pods",
  "services",
] as const;
export const isNamespaceColumn = (
  value: string
): value is (typeof namespaceColumns)[number] =>
  namespaceColumns.some((column) => column === value);
export const namespaceRows = (
  namespaces: readonly Namespace[],
  pods: readonly PodSummary[] | null,
  services: readonly { service: { namespace: string } }[] | null
): NamespaceRow[] =>
  namespaces.map((ns) => ({
    ...ns,
    pods:
      pods === null
        ? null
        : pods.filter((pod) => pod.namespace === ns.name).length,
    services:
      services === null
        ? null
        : services.filter((item) => item.service.namespace === ns.name).length,
  }));
export const namespaceMatches = (
  row: NamespaceRow,
  filter: string,
  phase: string
) => {
  if (phase && row.phase !== phase) {
    return false;
  }
  const query = filter.trim().toLowerCase();
  return (
    !query ||
    row.name.toLowerCase().includes(query) ||
    Object.entries(row.labels).some(([key, value]) =>
      `${key}=${value}`.toLowerCase().includes(query)
    )
  );
};
export const compareNamespaceRows = (
  a: NamespaceRow,
  b: NamespaceRow,
  sort: (typeof namespaceColumns)[number],
  dir: number
) => {
  const left =
    sort === "labels"
      ? Object.entries(a.labels)
          .map(([key, value]) => `${key}=${value}`)
          .join(", ")
      : a[sort];
  const right =
    sort === "labels"
      ? Object.entries(b.labels)
          .map(([key, value]) => `${key}=${value}`)
          .join(", ")
      : b[sort];
  if (left === null) {
    return right === null ? 0 : 1;
  }
  if (right === null) {
    return -1;
  }
  return (
    dir *
      (typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right))) ||
    a.name.localeCompare(b.name)
  );
};
