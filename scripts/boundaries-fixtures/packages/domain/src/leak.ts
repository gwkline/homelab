// violation: domain imports the api package, backwards
import { MachinesRpcs } from "@homelab/api/machines";

export const leak = typeof MachinesRpcs;
