#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { reportFailure } from "./errors.ts";
import { postRendererProgram } from "./post-renderer.ts";

NodeRuntime.runMain(
  postRendererProgram.pipe(
    Effect.provide(NodeServices.layer),
    Effect.tapCause(reportFailure)
  ),
  { disableErrorReporting: true }
);
