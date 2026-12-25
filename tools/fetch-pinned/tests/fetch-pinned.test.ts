import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { RequestListener } from "node:http";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Data, Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import renovate from "../../../renovate.json" with { type: "json" };
import { installBinaries, linuxArch, verifySha256 } from "../src/installer.ts";
import { pins } from "../src/pins.ts";

class TestServerError extends Data.TaggedError("TestServerError")<{
  readonly cause: unknown;
}> {}

const serve = (handler: RequestListener) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<{ server: ReturnType<typeof createServer>; url: string }>(
          (resolve, reject) => {
            const server = createServer(handler);
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address && typeof address === "object") {
                resolve({ server, url: `http://127.0.0.1:${address.port}` });
              } else {
                server.close();
                reject(
                  new TestServerError({
                    cause: "Test server did not bind to TCP",
                  })
                );
              }
            });
          }
        ),
      catch: (cause) => new TestServerError({ cause }),
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
  ).pipe(Effect.map(({ url }) => url));

const sha256 = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

describe("fetch-pinned", () => {
  it("includes versions and all required architecture checksums", () => {
    const dual = [
      "gh",
      "kubectl",
      "rustup",
      "cursorAgent",
      "docker",
      "compose",
      "buildx",
    ] as const;
    const amd64Only = [
      "kubectlCi",
      "shellcheck",
      "gitleaks",
      "actionlint",
      "zizmor",
      "hadolint",
    ] as const;
    const versionOnly = ["rust", "codex", "claude", "opencode"] as const;
    expect(Object.keys(pins).toSorted()).toEqual(
      [...dual, ...amd64Only, ...versionOnly].toSorted()
    );
    for (const name of dual) {
      expect(Object.keys(pins[name].sha256).toSorted()).toEqual([
        "amd64",
        "arm64",
      ]);
    }
    for (const name of amd64Only) {
      expect(Object.keys(pins[name].sha256)).toEqual(["amd64"]);
    }
    for (const pin of Object.values(pins)) {
      expect(pin.version).toMatch(/^\d+\.\d+\.\d+/u);
      if ("sha256" in pin) {
        for (const digest of Object.values(pin.sha256)) {
          expect(digest).toMatch(/^[0-9a-f]{64}$/u);
        }
      }
    }
  });

  it("exposes every annotated pin to Renovate with its current value", () => {
    const [manager] = renovate.customManagers;
    expect(manager?.managerFilePatterns).toContain(
      "/^tools/fetch-pinned/src/pins\\.ts$/"
    );
    const regex = manager?.matchStrings[1];
    expect(regex).toBeDefined();
    const source = readFileSync(
      new URL("../src/pins.ts", import.meta.url),
      "utf-8"
    );
    const extracted = [
      ...source.matchAll(new RegExp(regex ?? "(?!)", "gu")),
    ].map((match) => [match.groups?.depName, match.groups?.currentValue]);
    expect(extracted).toEqual([
      ["cli/cli", pins.gh.version],
      ["kubernetes/kubernetes", pins.kubectl.version],
      ["rust-lang/rust", pins.rust.version],
      ["rust-lang/rustup", pins.rustup.version],
      [pins.codex.packageName, pins.codex.version],
      [pins.claude.packageName, pins.claude.version],
      [pins.opencode.packageName, pins.opencode.version],
      ["cursor-agent", pins.cursorAgent.version],
      ["kubernetes/kubernetes", pins.kubectlCi.version],
      ["koalaman/shellcheck", pins.shellcheck.version],
      ["gitleaks/gitleaks", pins.gitleaks.version],
      ["rhysd/actionlint", pins.actionlint.version],
      ["zizmorcore/zizmor", pins.zizmor.version],
      ["hadolint/hadolint", pins.hadolint.version],
    ]);
    expect(extracted).toHaveLength(
      [...source.matchAll(/^\/\/ renovate:/gmu)].length
    );
  });

  it.effect(
    "maps Node's Linux architectures and rejects unsupported platforms",
    () =>
      Effect.gen(function* checkArchitecture() {
        expect(yield* linuxArch("linux", "x64")).toBe("amd64");
        expect(yield* linuxArch("linux", "arm64")).toBe("arm64");
        expect(yield* Effect.flip(linuxArch("linux", "riscv64"))).toMatchObject(
          {
            message: "Unsupported platform: linux/riscv64",
          }
        );
        expect(yield* Effect.flip(linuxArch("darwin", "arm64"))).toMatchObject({
          message: "Unsupported platform: darwin/arm64",
        });
      })
  );

  it.live("verifies a file's SHA-256 and rejects a bad pin", () =>
    Effect.gen(function* checkDigest() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const work = yield* fs.makeTempDirectoryScoped();
      const file = path.join(work, "sample");
      yield* fs.writeFileString(file, "abc");
      const correct =
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
      yield* verifySha256(file, correct);
      const error = yield* Effect.flip(verifySha256(file, "0".repeat(64)));
      expect(error).toMatchObject({
        message: expect.stringContaining("SHA-256 mismatch"),
      });
    }).pipe(Effect.provide(NodeServices.layer))
  );

  it.live(
    "retries a failed download and installs only the selected tar member",
    () =>
      Effect.gen(function* installFromServer() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner;
        const work = yield* fs.makeTempDirectoryScoped();
        const archive = path.join(work, "sample.tar.gz");
        yield* fs.writeFileString(
          path.join(work, "sample"),
          "#!/bin/sh\nprintf 'working\\n'\n"
        );
        yield* fs.writeFileString(path.join(work, "extra"), "do not install");
        expect(
          yield* spawner.exitCode(
            ChildProcess.make("tar", [
              "-czf",
              archive,
              "-C",
              work,
              "sample",
              "extra",
            ])
          )
        ).toBe(0);
        const bytes = yield* fs.readFile(archive);
        let attempts = 0;
        const url = yield* serve((_request, response) => {
          attempts += 1;
          if (attempts === 1) {
            response.writeHead(503).end();
          } else {
            response.end(bytes);
          }
        });
        const bindir = path.join(work, "out", "bin");
        yield* installBinaries(
          [{ name: "tool", url, sha256: sha256(bytes), member: "sample" }],
          bindir
        );
        const binary = path.join(bindir, "tool");
        expect(attempts).toBe(2);
        expect((yield* fs.stat(binary)).mode % 0o1000).toBe(0o755);
        expect(yield* fs.readDirectory(bindir)).toEqual(["tool"]);
        expect(yield* spawner.string(ChildProcess.make(binary))).toBe(
          "working\n"
        );
      }).pipe(Effect.provide(NodeServices.layer))
  );

  it.live("does not install an empty response when its checksum fails", () =>
    Effect.gen(function* rejectBadDownload() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const work = yield* fs.makeTempDirectoryScoped();
      const url = yield* serve((_request, response) => response.end());
      const bindir = path.join(work, "bin");
      const error = yield* Effect.flip(
        installBinaries([{ name: "tool", url, sha256: "0".repeat(64) }], bindir)
      );
      expect(error).toMatchObject({
        message: expect.stringContaining("SHA-256 mismatch"),
      });
      expect(yield* fs.exists(bindir)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer))
  );

  it.live("rejects an empty target list without installing anything", () =>
    Effect.gen(function* rejectMissingTargets() {
      const spawner = yield* ChildProcessSpawner;
      const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
      const command = ChildProcess.make(process.execPath, [main, "install"]);
      const child = yield* spawner.spawn(command);
      const { code, stderr } = yield* Effect.all(
        {
          code: child.exitCode,
          stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        },
        { concurrency: "unbounded" }
      );
      expect(code).not.toBe(0);
      expect(stderr).toContain("targets");
    }).pipe(Effect.provide(NodeServices.layer))
  );
});
