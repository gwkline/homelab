import { AppRoute } from "../registry/routes.ts";
import type { summarizeMachineVolumes } from "./machine-volumes.ts";
import { formatBytes } from "./storage-number-format.ts";
import { StoragePageDef } from "./storage-page-def.ts";

export const MachineCapacityHeader = StoragePageDef.fragment(
  (
    h,
    props: {
      readonly canOpenMachine: boolean;
      readonly name: string;
      readonly node: string | null;
      readonly sharedCount: number;
      readonly summary: ReturnType<typeof summarizeMachineVolumes> | undefined;
      readonly titleId: string;
      readonly volumeCount: number;
    }
  ) => {
    const {
      canOpenMachine,
      name,
      node,
      sharedCount,
      summary,
      titleId,
      volumeCount,
    } = props;
    const { available, capacity, percent, used } = summary ?? {};
    return h.header.class("storage-machine-header").children(
      h.div.class("storage-machine-heading").children(
        h.h3.attr("id", titleId).children(
          node !== null && canOpenMachine
            ? h.a
                .attr(
                  "href",
                  AppRoute.Machine.href({
                    params: { name: node },
                  })
                )
                .children(name)
            : name
        ),
        h.span.children(
          `${volumeCount} ${volumeCount === 1 ? "volume" : "volumes"}`
        )
      ),
      h.div.class("storage-machine-capacity").children(
        h.strong.children(
          available === undefined
            ? "Free space unavailable"
            : `${formatBytes(available)} free`
        ),
        node === null
          ? h.span.children("No machine reported")
          : h.span.children(
              `${used === undefined ? "Unknown" : formatBytes(used)} used / ${capacity === undefined ? "unknown" : formatBytes(capacity)} capacity`,
              percent === undefined ? null : ` · ${percent.toFixed(1)}% used`
            ),
        percent === undefined
          ? null
          : h.progress.attrs({
              "aria-label": `${name}: ${percent.toFixed(1)} percent used`,
              max: "100",
              value: String(percent),
            })
      ),
      sharedCount === 0
        ? null
        : h.p
            .class("storage-machine-note")
            .children(
              `${sharedCount} ${sharedCount === 1 ? "volume reports" : "volumes report"} shared disk capacity. Each estimated disk is counted once.`
            )
    );
  }
);
