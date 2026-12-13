import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";

import { coldBoots } from "./production-lifecycle.ts";

NodeRuntime.runMain(Effect.tryPromise(() => coldBoots()).pipe(Effect.asVoid));
