import type { TimelineEvent } from "@homelab/api/events";

import type { AppRoute } from "../registry/routes.ts";

type Search = Extract<AppRoute, { _tag: "Events" }>["search"];

export interface SubjectSummary {
  readonly count: number;
  readonly involved: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string | null;
  readonly reports: number;
  readonly uid: string | null;
  readonly warnings: number;
}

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

export const summarizeSubjects = (
  events: readonly TimelineEvent[]
): readonly SubjectSummary[] => {
  const byKey = new Map<string, SubjectSummary>();
  for (const event of events) {
    const involved = `${event.involvedKind}/${event.involvedName}`;
    const key = `${involved}@${event.involvedNamespace ?? "_cluster"}`;
    const prev = byKey.get(key);
    const warnings = (prev?.warnings ?? 0) + (event.type === "Warning" ? 1 : 0);
    const reports = (prev?.reports ?? 0) + (event.count ?? 1);
    const uid =
      prev === undefined || prev.uid === event.involvedUid
        ? event.involvedUid
        : null;
    byKey.set(key, {
      count: (prev?.count ?? 0) + 1,
      involved,
      kind: event.involvedKind,
      name: event.involvedName,
      namespace: event.involvedNamespace,
      reports,
      uid,
      warnings,
    });
  }
  return [...byKey.values()]
    .toSorted(
      (a, b) =>
        b.warnings - a.warnings ||
        b.reports - a.reports ||
        b.count - a.count ||
        a.name.localeCompare(b.name)
    )
    .slice(0, 5);
};
