import { Layer } from "effect";

import { GetMachineFleetLayer } from "./get-machine-fleet.ts";
import { GetMachineLoadLayer } from "./get-machine-load.ts";
import { WatchMachinePodsLayer } from "./watch-machine-pods.ts";
import { WatchMachinesLayer } from "./watch-machines.ts";

export { GetMachineFleet } from "./get-machine-fleet.ts";
export { GetMachineLoad } from "./get-machine-load.ts";
export { WatchMachinePods } from "./watch-machine-pods.ts";
export { WatchMachines } from "./watch-machines.ts";

// Every query layer the machine pages use, provided once by each page.
export const MachineQueries = Layer.mergeAll(
  WatchMachinesLayer,
  WatchMachinePodsLayer,
  GetMachineLoadLayer,
  GetMachineFleetLayer
);
