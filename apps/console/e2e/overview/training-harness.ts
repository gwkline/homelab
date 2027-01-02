import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole } from "../parity/harness.ts";

type FixtureCommand =
  | "healthy"
  | "unhealthy"
  | "malform"
  | "restore"
  | "pending"
  | "clear-pending"
  | "recovered"
  | "grant-reconciliation"
  | "hide-artifacts"
  | "show-artifacts"
  | "unlisted-serving";
type Control = (command: FixtureCommand) => Promise<void>;

export const withConsole = async (
  run: (console: ConsoleServer) => Promise<void>,
  training?: NonNullable<Parameters<typeof startConsole>[12]>["training"]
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
    training === undefined ? {} : { training }
  );
  // slop: always close the fixture child process.
  try {
    await run(console);
  } finally {
    await console.close();
  }
};

export const withTrainingRelease = async (
  run: (console: ConsoleServer, control: Control) => Promise<void>,
  mode: "release" | "read-only" | "denied" = "release"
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
    const servingUrl = `http://127.0.0.1:${port}`;
    const healthUrl = `${servingUrl}/readyz`;
    let readOnlyDatabaseUrl: string | undefined;
    if (mode === "denied") {
      // slop: the harness reads only the disposable database URL it passes to the child.
      const database = process.env.CONSOLE_TRAINING_DATABASE_URL;
      assert.ok(database);
      const readOnlyUrl = new URL(database);
      readOnlyUrl.username = "training_test_denied";
      await control("grant-reconciliation");
      readOnlyDatabaseUrl = readOnlyUrl.toString();
    }
    const releaseEnv =
      mode === "release"
        ? {
            CONSOLE_TRAINING_RELEASE_TOKEN: "synthetic",
            CONSOLE_TRAINING_RELEASE_URL: `${servingUrl}/switch`,
          }
        : {
            CONSOLE_TRAINING_RELEASE_TOKEN: undefined,
            CONSOLE_TRAINING_RELEASE_URL: undefined,
          };
    await withConsole((console) => run(console, control), {
      CONSOLE_TRAINING_HEALTH_URL: healthUrl,
      ...(readOnlyDatabaseUrl === undefined
        ? {}
        : { CONSOLE_TRAINING_DATABASE_URL: readOnlyDatabaseUrl }),
      ...releaseEnv,
    });
  } finally {
    fixture.kill();
    await exit;
  }
};

export const withPendingPromotion = async (
  control: Control,
  run: () => Promise<void>
) => {
  await control("pending");
  // slop: remove the synthetic journal entry even if the browser assertions fail.
  try {
    await run();
  } finally {
    await control("clear-pending");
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

export const withMissingArtifactView = async (
  control: Control,
  run: () => Promise<void>
) => {
  await control("hide-artifacts");
  // slop: restore the disposable view even if the browser assertions fail.
  try {
    await run();
  } finally {
    await control("show-artifacts");
  }
};
