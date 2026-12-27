import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeFileSystem } from "@effect/platform-node";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { stringify } from "yaml";

import { runAdminHygiene } from "../src/admin-hygiene.ts";
import { exitCodeForError, hostOpsError } from "../src/errors.ts";
import { HostExec } from "../src/host-exec.ts";
import { K3S_VERSION } from "../src/versions.ts";

const main = fileURLToPath(
  new URL("../src/admin-hygiene-main.ts", import.meta.url)
);
const embeddedCA = "ZW1iZWRkZWQtZml4dHVyZS1jYQ==";
const caPath = "./fixture-ca.pem";
const token = "synthetic-token-value";
const key = "synthetic-client-key";
const cert = "synthetic-client-cert";
const localPin = "v1.36.6+k3s1";
let dir: string;
let kubeconfig: string;

beforeEach(() =>
  mkdtemp(path.join(tmpdir(), "admin-hygiene-")).then((fixtureDir) => {
    dir = fixtureDir;
    kubeconfig = path.join(dir, "kubeconfig-homelab");
  })
);

afterEach(() => rm(dir, { force: true, recursive: true }));

const fixture = (clusters: readonly Record<string, unknown>[]) =>
  Effect.promise(() =>
    writeFile(
      kubeconfig,
      stringify({
        clusters: clusters.map((cluster, index) => ({
          cluster,
          name: `cluster-${index}`,
        })),
        contexts: clusters.map((_, index) => ({
          context: { cluster: `cluster-${index}`, user: "fixture" },
          name: `context-${index}`,
        })),
        "current-context": "context-0",
        users: [
          {
            name: "fixture",
            user: {
              "client-certificate-data": cert,
              "client-key-data": key,
              token,
            },
          },
        ],
      })
    )
  );

const runCli = (args: readonly string[]) =>
  new Promise<{ exitCode: number; stderr: string; stdout: string }>(
    (resolve, reject) => {
      execFile(
        process.execPath,
        [main, ...args],
        {
          env: {
            ...process.env,
            HOME: dir,
            PATH: `${dir}${path.delimiter}${process.env.PATH}`,
          },
        },
        (error, stdout, stderr) => {
          if (error && typeof error.code !== "number") {
            reject(
              new Error("admin-hygiene did not exit normally", { cause: error })
            );
            return;
          }
          resolve({
            exitCode: typeof error?.code === "number" ? error.code : 0,
            stderr,
            stdout,
          });
        }
      );
    }
  );

const run = (args: readonly string[]) =>
  runAdminHygiene(args).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.provideService(
      HostExec,
      HostExec.of({
        hasBinary: () => Effect.succeed(false),
        run: () =>
          Effect.fail(hostOpsError("process", "unexpected subprocess")),
      })
    ),
    Effect.match({
      onFailure: (error) => ({
        exitCode: exitCodeForError(error),
        stderr: `${error.message}\n`,
        stdout: "",
      }),
      onSuccess: (outcome) => ({
        exitCode: outcome.exitCode,
        stderr: outcome.stderr.map((line) => `${line}\n`).join(""),
        stdout: outcome.stdout.map((line) => `${line}\n`).join(""),
      }),
    })
  );

const Json = Schema.fromJsonString(Schema.Unknown);

const withVersions = (client = "v1.36.0") => [
  "--kubeconfig",
  kubeconfig,
  "--client-version",
  client,
  "--server-version",
  localPin,
];

describe("admin-hygiene", () => {
  it.effect.each(["v1.35.9", "v1.36.0", "v1.37.1"])(
    "accepts %s and both forms of configured CA",
    (client) =>
      Effect.gen(function* () {
        yield* fixture([
          {
            "certificate-authority-data": embeddedCA,
            "insecure-skip-tls-verify": false,
          },
          { "certificate-authority": caPath },
        ]);
        const result = yield* run(withVersions(client));
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("passed for 2 cluster(s)");
        expect(result.stderr).toBe("");
      })
  );

  it.effect(
    "rejects skipped TLS verification and names the setting to remove",
    () =>
      Effect.gen(function* () {
        yield* fixture([
          {
            "certificate-authority-data": embeddedCA,
            "insecure-skip-tls-verify": true,
          },
        ]);
        const result = yield* run(withVersions());
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toContain("remove insecure-skip-tls-verify");
        expect(result.stdout).toContain("serving certificate SANs");
      })
  );

  it.effect.each([
    {},
    { "certificate-authority": "", "certificate-authority-data": " " },
  ])("rejects absent or blank CA fields (%j)", (cluster) =>
    Effect.gen(function* () {
      yield* fixture([cluster]);
      const result = yield* run(withVersions());
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(
        "configure certificate-authority-data or certificate-authority"
      );
    })
  );

  it.effect("rejects a kubeconfig with no clusters", () =>
    Effect.gen(function* () {
      yield* fixture([]);
      const result = yield* run(withVersions());
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain("Kubeconfig has no clusters to check.");
    })
  );

  it.effect.each([
    { client: "v1.33.9", tooOld: true },
    { client: "v0.38.0", tooOld: true },
    { client: "v1.38.0", tooOld: false },
    { client: "v2.35.0", tooOld: false },
  ])(
    "rejects $client and suggests a matching release (too old: $tooOld)",
    ({ client, tooOld }) =>
      Effect.gen(function* () {
        yield* fixture([{ "certificate-authority-data": embeddedCA }]);
        const result = yield* run(withVersions(client));
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toContain(
          `kubectl ${client} vs k3s ${localPin}: unsupported`
        );
        expect(result.stdout.includes("brew upgrade kubernetes-cli")).toBe(
          tooOld
        );
        expect(result.stdout).toMatch(
          /install matching kubectl from https:\/\/dl\.k8s\.io\/release\/v1\.36\.6\/bin\/\w+\/\w+\/kubectl(?:\.exe)?\n/u
        );
      })
  );

  it.effect(
    "checks every cluster by default and only the referenced cluster with --context",
    () =>
      Effect.gen(function* () {
        yield* fixture([
          { "certificate-authority": caPath },
          { "insecure-skip-tls-verify": true },
        ]);
        expect((yield* run(withVersions())).exitCode).toBe(1);
        const selected = yield* run([
          ...withVersions(),
          "--context",
          "context-0",
        ]);
        expect(selected.exitCode).toBe(0);
        expect(selected.stdout).toContain("passed for 1 cluster(s)");
        const missing = yield* run([...withVersions(), "--context", "missing"]);
        expect(missing).toEqual({
          exitCode: 2,
          stderr: "the requested kubeconfig context is missing or ambiguous\n",
          stdout: "",
        });
      })
  );

  it.effect("emits a JSON report without echoing any credential material", () =>
    Effect.gen(function* () {
      yield* fixture([
        {
          "certificate-authority": caPath,
          "certificate-authority-data": embeddedCA,
        },
      ]);
      const result = yield* run([...withVersions(), "--json"]);
      expect(result.exitCode).toBe(0);
      expect(yield* Schema.decodeEffect(Json)(result.stdout)).toEqual({
        ok: true,
        tls: { clustersChecked: 1, ok: true, problems: [] },
        version: {
          clientVersion: "v1.36.0",
          ok: true,
          remediation: null,
          serverVersion: localPin,
        },
      });
      for (const material of [embeddedCA, caPath, token, key, cert]) {
        expect(result.stdout + result.stderr).not.toContain(material);
      }
    })
  );

  it.effect(
    "defaults to the home kubeconfig, pinned k3s, and the local kubectl client version",
    () =>
      Effect.gen(function* () {
        yield* fixture([{ "certificate-authority-data": embeddedCA }]);
        yield* Effect.promise(() =>
          writeFile(
            path.join(dir, "kubectl"),
            `#!/bin/sh\n[ "$*" = "version --client -o json" ] || exit 4\nprintf '%s\\n' '{"clientVersion":{"gitVersion":"${K3S_VERSION}"}}'\n`,
            { mode: 0o700 }
          )
        );
        const result = yield* Effect.promise(() => runCli([]));
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(
          `kubectl ${K3S_VERSION} vs k3s ${K3S_VERSION}: supported`
        );
      })
  );

  it.effect(
    "reports usage and input errors without echoing untrusted input",
    () =>
      Effect.gen(function* () {
        expect(yield* run(["--context"])).toMatchObject({
          exitCode: 2,
          stdout: "",
        });
        expect(yield* run(withVersions())).toEqual({
          exitCode: 2,
          stderr: "could not read the kubeconfig\n",
          stdout: "",
        });
        yield* Effect.promise(() =>
          writeFile(kubeconfig, `clusters: [${token}\n`)
        );
        expect(yield* run(withVersions())).toEqual({
          exitCode: 2,
          stderr: "invalid kubeconfig YAML or cluster list\n",
          stdout: "",
        });
        yield* fixture([{ "certificate-authority": caPath }]);
        expect(yield* run(withVersions(token))).toEqual({
          exitCode: 2,
          stderr: "invalid client version; expected v<major>.<minor>.<patch>\n",
          stdout: "",
        });
      })
  );
});
