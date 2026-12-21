import type { AppRoute } from "../registry/routes.ts";

type Search = Extract<AppRoute, { _tag: "Events" }>["search"];

const subjects: Readonly<Record<string, string>> = {
  CronJob: "Schedule",
  Deployment: "App",
  Job: "Run",
  Node: "Machine",
  Pod: "Instance",
  Service: "Service",
};

export const subjectLabel = (kind: string) =>
  Object.hasOwn(subjects, kind) ? subjects[kind] : undefined;

// Links from other pages pin a single identity. Keep the raw ID editable
// in Filters without making it the name people scan in the toolbar.
export const activityScope = (search: Search) => {
  const { involved, objectNamespace, objectUid } = search;
  const [kind, name, extra] = involved?.split("/") ?? [];
  const label = kind && subjectLabel(kind);
  if (label && name && extra === undefined && objectUid && objectNamespace) {
    return [
      {
        id: "involved",
        label,
        value: `${name} · ${objectNamespace}`,
      },
    ];
  }
  return [
    ...(involved ? [{ id: "involved", label: "Object", value: involved }] : []),
    ...(objectNamespace
      ? [
          {
            id: "objectNamespace",
            label: "Object namespace",
            value: objectNamespace,
          },
        ]
      : []),
    ...(objectUid
      ? [{ id: "objectUid", label: "Object UID", value: objectUid }]
      : []),
  ];
};
