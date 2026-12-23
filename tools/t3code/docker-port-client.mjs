import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { runMain } from "@effect/platform-node/NodeRuntime";
import { Effect } from "effect";

import { run } from "./docker-port-client.ts";

runMain(Effect.provide(run(process.argv.slice(2)), NodeFileSystem.layer));
