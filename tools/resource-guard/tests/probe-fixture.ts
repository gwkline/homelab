import { existsSync } from "node:fs";

import { configFromEnv } from "../config.ts";
import { serializedBuild, supervise } from "../guard.ts";
import { runMain } from "../runtime.ts";

const [mode, ready = "", recovery = "", executable, ...args] =
  process.argv.slice(2);
if (executable === undefined) {
  throw new Error("fixture requires a command");
}
const config = configFromEnv(process.env, mode === "run" ? "run" : "build");
const probe = () => {
  if (mode === "error" || (mode === "build-error" && existsSync(ready))) {
    throw new Error("stat failed");
  }
  if (ready && existsSync(ready)) {
    return 0;
  }
  if (recovery && !existsSync(recovery)) {
    return config.startBytes - 1;
  }
  return config.startBytes;
};
const execute = mode?.startsWith("build") ? serializedBuild : supervise;
void runMain(execute([executable, ...args], config, process.env, probe));
