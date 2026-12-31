import { NodeServices } from "@effect/platform-node";
import { runMain } from "@effect/platform-node/NodeRuntime";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";

import { AgentStateIOLive } from "./agent-state-io.ts";
import { agentStateRestore, agentStateSave } from "./agent-state.ts";

const target = {
  home: Argument.String("home"),
  stateDir: Argument.String("state-dir"),
};

const restore = Command.make("restore", target, agentStateRestore);
const save = Command.make("save", target, (input) =>
  agentStateSave({
    ...input,
    lockPath: process.env.AGENT_STATE_LOCK || undefined,
  })
);

Command.make("agent-state").pipe(
  Command.withSubcommands([restore, save]),
  Command.run({ version: "1.0.0" }),
  Effect.provide([NodeServices.layer, AgentStateIOLive]),
  runMain
);
