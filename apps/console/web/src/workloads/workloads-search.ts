export interface WorkloadsSearch {
  attention?: "only" | undefined;
  dir?: "asc" | "desc" | undefined;
  filter?: string | undefined;
  infra?: "all" | undefined;
  namespace?: string | undefined;
  revisions?: "all" | undefined;
  sort?:
    | "name"
    | "namespace"
    | "kind"
    | "pods"
    | "health"
    | "age"
    | "readiness"
    | undefined;
  uid?: string | undefined;
}

const sortValues = [
  "name",
  "namespace",
  "kind",
  "pods",
  "health",
  "age",
  "readiness",
] as const;

export const decodeWorkloadsSearch = (value?: string): WorkloadsSearch => {
  if (value === undefined) {
    return {};
  }
  const params = new URLSearchParams(value);
  const dir = params.get("dir");
  const sortValue = params.get("sort");
  const sort = sortValues.find((candidate) => candidate === sortValue);
  return {
    ...(params.get("attention") === "only"
      ? { attention: "only" as const }
      : {}),
    ...(dir === "asc" || dir === "desc" ? { dir } : {}),
    ...(params.has("filter") ? { filter: params.get("filter") ?? "" } : {}),
    ...(params.get("infra") === "all" ? { infra: "all" as const } : {}),
    ...(params.has("namespace")
      ? { namespace: params.get("namespace") ?? "" }
      : {}),
    ...(params.get("revisions") === "all" ? { revisions: "all" as const } : {}),
    ...(sort === undefined ? {} : { sort }),
    ...(params.has("uid") ? { uid: params.get("uid") ?? "" } : {}),
  };
};

export const encodeWorkloadsSearch = (
  search: WorkloadsSearch
): string | undefined => {
  const params = new URLSearchParams();
  if (search.attention !== undefined) {
    params.set("attention", search.attention);
  }
  if (search.dir !== undefined) {
    params.set("dir", search.dir);
  }
  if (search.filter !== undefined) {
    params.set("filter", search.filter);
  }
  if (search.infra !== undefined) {
    params.set("infra", search.infra);
  }
  if (search.namespace !== undefined) {
    params.set("namespace", search.namespace);
  }
  if (search.revisions !== undefined) {
    params.set("revisions", search.revisions);
  }
  if (search.sort !== undefined) {
    params.set("sort", search.sort);
  }
  if (search.uid !== undefined) {
    params.set("uid", search.uid);
  }
  return params.size === 0 ? undefined : params.toString();
};
