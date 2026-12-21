import type { StorageSnapshot, StorageTrends } from "@homelab/api/storage";

import type { AppRoute } from "../registry/routes.ts";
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

export const VolumeMap = StoragePageDef.fragment(
  (
    h,
    route: Extract<AppRoute, { _tag: "Storage" }>,
    snapshot: StorageSnapshot,
    trends: StorageTrends | null,
    status: "connecting" | "down" | "live"
  ) => {
    const { map, node, filter, namespace, range = "24h" } = route.search;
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
    const current = trends?.range === range ? trends : null;
    const ready =
      current &&
      status === "live" &&
      (current.state === "available" || current.state === "partial");
    const entries = volumes.map((volume) => {
      const label = `${volume.namespace}/${volume.claim}`;
      const identity = { label, shortLabel: volume.claim };
      if (growth) {
        // Count each volume once even when several machines report its usage.
        const change = ready
          ? fastestChangeOf(volume, current.series, node)?.change
          : undefined;
        return {
          ...identity,
          bytes: change?.bytes ?? 0,
          href: volumeLink(route, volume, change?.node ?? node),
          missing: !change,
        };
      }
      const sample = observationOf(volume, node);
      const used = sample?.used;
      const capacity = sample?.capacity;
      const valid =
        used?._tag === "observed" &&
        !(capacity?._tag === "observed" && used.value > capacity.value);
      return {
        ...identity,
        bytes: valid ? used.value : 0,
        href: volumeLink(route, volume, sample?.node ?? undefined),
        missing: !valid,
      };
    });
    const caption = growth
      ? growthCaption(
          entries,
          range,
          node,
          ready ? undefined : trendMessageOf(current, status)
        )
      : undefined;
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
