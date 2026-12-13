import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { postRendererProgram } from "./post-renderer.ts";

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

// `helm --post-renderer` runs this file when the deployment wires the port in;
// until then the module is inert on import.
if (invokedDirectly) {
  NodeRuntime.runMain(
    postRendererProgram.pipe(Effect.provide(NodeServices.layer))
  );
}
