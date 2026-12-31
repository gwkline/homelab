import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole } from "../parity/harness.ts";

type FixtureCommand = "healthy" | "unhealthy" | "malform" | "restore";
type Control = (command: FixtureCommand) => Promise<void>;

export const withConsole = async (
  run: (console: ConsoleServer) => Promise<void>,
  trainingServingUrl?: string
) => {
  const console = await startConsole(
    false,
    undefined,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    "available",
    false,
    undefined,
    trainingServingUrl
  );
  // slop: always close the fixture child process.
  try {
    await run(console);
  } finally {
    await console.close();
  }
};

export const withTrainingRelease = async (
  run: (console: ConsoleServer, control: Control) => Promise<void>
) => {
  const fixture = fork(
    new URL("../../tests/support/training-browser.ts", import.meta.url)
  );
  const exit = once(fixture, "exit");
  // slop: always close the synthetic service child process.
  try {
    const [port] = await once(fixture, "message");
    assert.ok(typeof port === "number");
    const control: Control = async (command) => {
      const reply = once(fixture, "message");
      fixture.send(command);
      const [ack] = await reply;
      assert.equal(ack, command);
    };
    await withConsole(
      (console) => run(console, control),
      `http://127.0.0.1:${port}`
    );
  } finally {
    fixture.kill();
    await exit;
  }
};

export const withMalformedReconciliation = async (
  control: Control,
  run: () => Promise<void>
) => {
  await control("malform");
  // slop: restore the synthetic row even if the browser assertions fail.
  try {
    await run();
  } finally {
    await control("restore");
  }
};
