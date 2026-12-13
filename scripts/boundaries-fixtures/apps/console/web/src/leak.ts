// violation: the web app imports server code
import { MachinesState } from "../../server/src/machines-state.ts";

export const leak = typeof MachinesState;
