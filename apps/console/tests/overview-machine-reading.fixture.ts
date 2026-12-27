import type { MachinesWatch } from "@homelab/api/machines";

import type { Reading } from "../web/src/data/reading.ts";

export const notReadyDesktop = (asOf: string): Reading<MachinesWatch> => ({
  asOf,
  data: {
    lastUpdatedAt: asOf,
    machines: [
      {
        arch: "",
        cordoned: false,
        cpuCores: 0,
        created: asOf,
        internalIp: null,
        kernelVersion: "",
        kubeletVersion: "",
        memoryBytes: 0,
        name: "desktop",
        os: "",
        podCapacity: 0,
        ready: false,
        roles: [],
      },
    ],
    since: null,
    status: "live",
    usage: [],
    usageIssues: [],
    usageLastUpdatedAt: null,
    usageTrend: { cpu: [], cpuStale: false, memory: [], memoryStale: false },
    usageUnavailable: false,
  },
  state: "live",
});
