import { MachinesRpcs } from "./machines.ts";
import { StorageRpcs } from "./storage.ts";
import { UptimeRpcs } from "./uptime.ts";

export const ConsoleRpcs = MachinesRpcs.merge(StorageRpcs, UptimeRpcs);
