import { Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";
import {
  ChildProcessSpawner,
  ExitCode,
  make,
} from "effect/process/ChildProcessSpawner";
import { describe, expect, it, vi } from "vitest";

import { dockerDesktopClient } from "../docker-desktop-client.ts";
import { workVmClient } from "../work-vm-client.ts";

const HOME = "/home/work user";
const ROOT = `${HOME}/.t3/tools/work-desktop-vm`;

describe.each([
  {
    args: [],
    binary: "/usr/local/bin/docker",
    client: dockerDesktopClient,
    credentials: ["tls/ca.pem", "tls/cert.pem", "tls/key.pem"],
    env: {
      DOCKER_CERT_PATH: `${ROOT}/tls`,
      DOCKER_HOST: "tcp://10.42.1.1:2376",
      DOCKER_TLS_VERIFY: "1",
    },
    error: "work desktop Docker credentials are not provisioned",
  },
  {
    args: [
      "-p",
      "2222",
      "-i",
      `${ROOT}/id_ed25519`,
      "-o",
      "BatchMode=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      `UserKnownHostsFile=${ROOT}/known_hosts`,
      "-o",
      "GlobalKnownHostsFile=/dev/null",
      "-o",
      "ConnectTimeout=10",
      "workvm@10.42.1.1",
    ],
    binary: "/usr/bin/ssh",
    client: workVmClient,
    credentials: ["id_ed25519", "known_hosts"],
    env: undefined,
    error: "work-vm: desktop VM identity is not provisioned",
  },
])("$binary", ({ args, binary, client, credentials, env, error }) => {
  const fixture = (code: number, readable: readonly string[]) => {
    const exitCode = vi.fn(() => Effect.succeed(ExitCode(code)));
    const spawner = make(() => Effect.die("unexpected spawn"));
    const access = vi.fn((path: string, options) =>
      readable.includes(path)
        ? Effect.void
        : FileSystem.makeNoop({}).access(path, options)
    );
    const run = (home: string | undefined, argv: readonly string[]) =>
      Effect.runSync(
        client(home, argv).pipe(
          Effect.provideService(ChildProcessSpawner, { ...spawner, exitCode }),
          Effect.provideService(
            FileSystem.FileSystem,
            FileSystem.makeNoop({ access })
          )
        )
      );
    return { access, exitCode, run };
  };

  const paths = credentials.map((path) => `${ROOT}/${path}`);

  it.each([
    { argv: [], code: 0 },
    { argv: ["arg with spaces", "--", ""], code: 37 },
  ])("forwards argv, inherits stdio, and returns $code", ({ argv, code }) => {
    const { access, exitCode, run } = fixture(code, paths);
    expect(run(HOME, argv)).toBe(code);
    expect(access.mock.calls).toEqual(
      paths.map((path) => [path, { readable: true }])
    );
    expect(exitCode).toHaveBeenCalledExactlyOnceWith(
      ChildProcess.make(binary, [...args, ...argv], {
        detached: false,
        env,
        extendEnv: true,
        stderr: "inherit",
        stdin: "inherit",
        stdout: "inherit",
      })
    );
  });

  it("fails before starting the child if a credential is unreadable", () => {
    const { exitCode, run } = fixture(0, paths.slice(0, -1));
    expect(() => run(HOME, [])).toThrow(error);
    expect(exitCode).not.toHaveBeenCalled();
  });

  it("does not look up credentials when HOME is unset", () => {
    const { access, exitCode, run } = fixture(0, []);
    expect(() => run(undefined, [])).toThrow("HOME: parameter not set");
    expect(access).not.toHaveBeenCalled();
    expect(exitCode).not.toHaveBeenCalled();
  });
});
