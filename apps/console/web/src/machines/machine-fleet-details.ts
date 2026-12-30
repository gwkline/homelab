import type { MachinesWatch } from "@homelab/api/machines";
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import type { Machine } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";

import { AppRoute } from "../registry/routes.ts";
import {
  availabilityOf,
  drainingOf,
  FleetNotice,
  fleetEvidenceOf,
  fleetRole,
  gpuOf,
  headroomOf,
  lastSeenOf,
  modelEligibilityOf,
  storageOf,
} from "./fleet-evidence.ts";
import { OfflinePreview } from "./machine-offline-preview.ts";
import { MachinePageDef } from "./machine-page-def.ts";

const enrollments = {
  disabled: "Disabled",
  enrolled: "Enrolled",
  pending: "Pending enrollment",
  unregistered: "Unregistered",
};

const unmeasured = (gpu: MachineFleetHost["compute"]["gpu"] | undefined) =>
  gpu !== undefined &&
  gpu.model === null &&
  [gpu.installed, gpu.allocatableDevices, gpu.availableVramBytes].every(
    (value) => value === "unknown"
  );

export const MachineFleetDetails = MachinePageDef.fragment(
  (h, machine: Machine, watch: MachinesWatch, expanded: boolean) => {
    const { notice, snapshot } = fleetEvidenceOf(h.queries.fleet);
    const host = snapshot?.hosts.find(({ id }) => id === machine.name);
    const membership = snapshot === null ? "Unknown" : "Unregistered";
    const headroom = headroomOf(host);
    const gpu = gpuOf(host);
    const modelReason = host?.modelEligibility.reason;
    return h.section
      .attrs({ "aria-label": "Fleet role & compute" })
      .class("panel", "machine-fleet")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("Fleet role & compute")),
        h.div.class("panel-body").children(
          FleetNotice(
            h,
            notice,
            AppRoute.Machine.href({ params: { name: h.props.machine } })
          ),
          h.div.class("machine-fleet-grid").children(
            KeyValueGrid(h, {
              facts: [
                ...(host === undefined || host.declaredRole === "unknown"
                  ? []
                  : [
                      {
                        term: "Declared role",
                        value: fleetRole(host.declaredRole),
                      },
                    ]),
                {
                  term: "Actual role",
                  value:
                    host === undefined
                      ? membership
                      : fleetRole(host.actualRole),
                },
                { term: "Availability", value: availabilityOf(host) },
                {
                  term: "Enrollment",
                  value:
                    host === undefined
                      ? membership
                      : enrollments[host.enrollment],
                },
                {
                  term: "Scheduling",
                  value: machine.cordoned
                    ? "Paused (cordoned)"
                    : "Not cordoned",
                },
                { term: "Drain", value: drainingOf(host) },
                { term: "Last seen", value: lastSeenOf(host) },
                {
                  term: "Model eligibility",
                  value:
                    modelReason === undefined
                      ? modelEligibilityOf(host)
                      : `${modelEligibilityOf(host)} — ${modelReason}`,
                },
              ],
              label: "Fleet role",
            }),
            h.div.children(
              h.h3.children("Compute headroom"),
              KeyValueGrid(h, {
                facts: [
                  {
                    term: "CPU (Allocatable / Requested)",
                    value: headroom.cpu,
                  },
                  {
                    term: "Memory (Allocatable / Requested)",
                    value: headroom.memory,
                  },
                ],
                label: "Compute headroom",
              }),
              h.h3.children("GPU"),
              unmeasured(host?.compute.gpu)
                ? h.p.class("muted").children("Not measured")
                : KeyValueGrid(h, {
                    facts: [
                      { term: "GPU status", value: gpu.installed },
                      { term: "GPU model", value: gpu.model },
                      { term: "Allocatable GPU devices", value: gpu.devices },
                      { term: "Available VRAM", value: gpu.vram },
                    ],
                    label: "GPU",
                  })
            )
          ),
          h.details.class("machine-fleet-storage").children(
            h.summary.children("Storage breakdown"),
            KeyValueGrid(h, {
              facts: storageOf(host).map(({ label, value }) => ({
                term: label,
                value,
              })),
              label: "Storage breakdown",
            })
          ),
          OfflinePreview(
            h,
            machine.name,
            expanded,
            host === undefined || snapshot === null
              ? null
              : [
                  host,
                  snapshot.hosts,
                  watch.status === "live" ? watch.machines : null,
                ]
          )
        )
      );
  }
);
