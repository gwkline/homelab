import { MachinesRpcs } from "./machines.ts";
import { StorageRpcs } from "./storage.ts";

export const ConsoleRpcs = MachinesRpcs.merge(StorageRpcs);
