import type {
  StorageObservation,
  StorageSnapshot,
  StorageTrends,
  StorageVolume,
} from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";
import { analyzeSharedDisks, volumeKey } from "./shared-disk.ts";
import { spaceMap } from "./space-map.ts";
import { trendMessageOf } from "./storage-format.ts";
import {
  fastestChangeOf,
  filterVolumes,
  observationOf,
  StorageMessage,
  StoragePageDef,
} from "./storage-page-def.ts";
import { volumeLink } from "./volume-link.ts";

const growthCaption = (
  entries: readonly { bytes: number; missing: boolean }[],
  range: string,
  node: string | undefined,
  unavailable: string | undefined
) => {
  if (!entries.length) {
    return "No matching volumes.";
  }
  if (unavailable) {
    return unavailable;
  }
  const missing = entries.filter((entry) => entry.missing).length;
  const measured = entries.length - missing;
  if (!measured) {
    return `No volumes have enough history to compare over ${range}.`;
  }
  const growing = entries.filter((entry) => entry.bytes > 0).length;
  return `${growing} of ${measured} grew over ${range}${missing ? ` · ${missing} without comparison` : ""}${node ? "" : " · Largest increase per volume"}`;
};

const usedBytesOf = (sample: StorageObservation | undefined) => {
  const used = sample?.used;
  const capacity = sample?.capacity;
  return used?._tag === "observed" &&
    !(capacity?._tag === "observed" && used.value > capacity.value)
    ? used.value
    : 0;
};

type StorageRoute = Extract<AppRoute, { _tag: "Storage" }>;

const usedEntriesOf = (
  snapshot: StorageSnapshot,
  volumes: readonly StorageVolume[],
  route: StorageRoute
) => {
  const { node } = route.search;
  const shared = analyzeSharedDisks(snapshot.volumes, node);
  const matching = new Set(volumes);
  const grouped = new Map(
    [...new Set(shared.duplicateUsageByVolume.values())].map(
      (group) =>
        [group, group.volumes.filter((volume) => matching.has(volume))] as const
    )
  );
  let collapsedCount = 0;
  const entries = volumes.flatMap((volume) => {
    const label = volumeKey(volume);
    const group = shared.duplicateUsageByVolume.get(label);
    const members = group === undefined ? undefined : grouped.get(group);
    if (group !== undefined && members !== undefined && members.length > 1) {
      if (members[0] !== volume) {
        return [];
      }
      let bytes = 0;
      for (const member of members) {
        bytes = Math.max(bytes, usedBytesOf(observationOf(member, node)));
      }
      collapsedCount += members.length;
      return {
        bytes,
        href:
          node === group.node
            ? "#storage-volumes"
            : AppRoute.Storage.href({
                search: { ...route.search, node: group.node },
              }),
        id: group.id,
        label: `${group.node} · shared disk (${members.length} volumes)`,
        shortLabel: `${group.node} shared (${members.length})`,
      };
    }
    const sample = observationOf(volume, node);
    return {
      bytes: usedBytesOf(sample),
      href: volumeLink(route, volume, sample?.node ?? undefined),
      label,
      shortLabel: volume.claim,
    };
  });
  const caption =
    collapsedCount === 0
      ? undefined
      : `${collapsedCount} shared-disk volumes grouped to avoid double counting · Select for volumes or history`;
  return { caption, entries };
};

const growthEntriesOf = (
  volumes: readonly StorageVolume[],
  route: StorageRoute,
  trends: StorageTrends | null,
  status: "connecting" | "down" | "live"
) => {
  const { node, range = "24h" } = route.search;
  const current = trends?.range === range ? trends : null;
  const ready =
    current &&
    status === "live" &&
    (current.state === "available" || current.state === "partial");
  const entries = volumes.map((volume) => {
    // Count each volume once even when several machines report its usage.
    const change = ready
      ? fastestChangeOf(volume, current.series, node)?.change
      : undefined;
    return {
      bytes: change?.bytes ?? 0,
      href: volumeLink(route, volume, change?.node ?? node),
      label: volumeKey(volume),
      missing: !change,
      shortLabel: volume.claim,
    };
  });
  const caption = growthCaption(
    entries,
    range,
    node,
    ready ? undefined : trendMessageOf(current, status)
  );
  return { caption, entries };
};

export const VolumeMap = StoragePageDef.fragment(
  (
    h,
    route: StorageRoute,
    snapshot: StorageSnapshot,
    trends: StorageTrends | null,
    status: "connecting" | "down" | "live"
  ) => {
    const { map, node, filter, namespace } = route.search;
    const growth = map === "growth";
    const volumes = filterVolumes(
      snapshot.volumes,
      filter ?? "",
      namespace,
      node
    );
    if (!volumes.length && !growth) {
      return null;
    }
    const { caption, entries } = growth
      ? growthEntriesOf(volumes, route, trends, status)
      : usedEntriesOf(snapshot, volumes, route);
    return spaceMap(h, entries, "Space by app volume", {
      caption,
      controls: h.div
        .class("space-mode")
        .attrs({ "aria-label": "Size tiles by", role: "group" })
        .children(
          ...(["Used", "Growth"] as const).map((label) =>
            h.button
              .attrs({
                "aria-pressed":
                  growth === (label === "Growth") ? "true" : "false",
                type: "button",
              })
              .on(
                "click",
                StorageMessage.ChangeMap({ growth: label === "Growth" })
              )
              .children(label)
          )
        ),
      growth,
    });
  }
);
