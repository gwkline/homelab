#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Exit, Layer, Runtime } from "effect";
import { CliError, CliOutput } from "effect/cli";

import { reportFailure } from "./errors.ts";
import { hardenProgram } from "./harden.ts";

const Live = Layer.provideMerge(ProcessLive, NodeServices.layer);
const formatter = CliOutput.defaultFormatter({ colors: false });
const output = CliOutput.layerPresenter({
  present: (event) =>
    event._tag === "InvalidInvocation"
      ? Console.error(formatter.formatErrors(event.errors))
      : CliOutput.defaultPresenter.present(event),
});

NodeRuntime.runMain(
  hardenProgram.pipe(
    Effect.provide(Layer.merge(Live, output)),
    Effect.tapCause(reportFailure)
  ),
  {
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      const result = Exit.findError(exit);
      if (
        result._tag === "Success" &&
        result.success instanceof CliError.ShowHelp &&
        result.success.errors.length > 0
      ) {
        onExit(2);
      } else {
        Runtime.defaultTeardown(exit, onExit);
      }
    },
  }
);
