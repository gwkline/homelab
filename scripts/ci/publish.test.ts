import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Console,
  Deferred,
  Effect,
  FileSystem,
  Schema,
  Sink,
  Stream,
} from "effect";
import {
  ChildProcessSpawner,
  ExitCode,
  make,
  makeHandle,
  ProcessId,
} from "effect/process/ChildProcessSpawner";

import { publish } from "./publish.ts";

const repo = "gwkline/homelab";
const sha = "1234567890abcdef";
const digest = `sha256:${"a".repeat(64)}`;
const image = (name: string) => `ghcr.io/${repo}/${name}`;
const ref = (name: string) => `${image(name)}@${digest}`;
const provenance = '{"builder":{"id":"example"}}\n';
const encodeImages = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ name: Schema.String })))
);

interface Call {
  readonly binary: string;
  readonly args: readonly unknown[];
  readonly tufRoot: unknown;
  readonly extendEnv: boolean | undefined;
}

interface Reply {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

interface Scenario {
  readonly names?: readonly string[];
  readonly digests?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
  readonly json?: string;
  readonly releaseSha?: string;
  readonly reply?: (call: Call) => Reply | undefined;
  readonly concurrent?: boolean;
}

const bytes = (text: string) => Stream.make(new TextEncoder().encode(text));

const defaultReply = (call: Call): Reply => {
  if (call.binary === "gh") {
    return { stdout: `${sha}\n` };
  }
  if (call.binary === "cp") {
    return {};
  }
  if (call.args[2] === "inspect") {
    return { stderr: "inspect diagnostics\n", stdout: provenance };
  }
  return { stdout: `${call.binary} ${String(call.args[0])} output\n` };
};

const exercise = Effect.fnUntraced(
  function* exercise(scenario: Scenario) {
    const fs = yield* FileSystem.FileSystem;
    const temp = yield* fs.makeTempDirectoryScoped({ prefix: "publish-test-" });
    const names = scenario.names ?? ["factory/worker", "console"];
    for (const [name, raw] of Object.entries(
      scenario.digests ??
        Object.fromEntries(names.map((entry) => [entry, `${digest}\n\n`]))
    )) {
      const slug = name.replaceAll("/", "-");
      const file = path.join(temp, "staged", `digest-${slug}`, "digest");
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, raw);
    }

    const preparing = yield* Deferred.make<boolean>();
    const signing = yield* Deferred.make<boolean>();
    const workerTag = yield* Deferred.make<boolean>();
    const releaseGates = new Map<string, Deferred.Deferred<boolean>>();
    for (const name of names) {
      releaseGates.set(ref(name), yield* Deferred.make<boolean>());
    }
    const releaseStarted = new Set<string>();
    const signed = new Set<string>();
    const inspected = new Set<string>();
    let initFinished = false;
    let headFinished = false;
    let headStarted = false;
    let inspectStarted = 0;
    let signStarted = 0;
    const calls: Call[] = [];
    const logs: string[] = [];

    const startRelease = Effect.fnUntraced(function* startRelease(
      call: Call,
      phase: "create" | "attest",
      imageRef: string
    ) {
      expect(headFinished).toBe(true);
      expect(signed.has(imageRef)).toBe(true);
      if (phase === "attest") {
        expect(inspected.has(imageRef)).toBe(true);
        expect(yield* fs.readFileString(String(call.args[5]))).toBe(provenance);
      }
      if (phase === "create" && imageRef === ref("factory/worker")) {
        yield* Deferred.succeed(workerTag, true);
      }
      const release = releaseGates.get(imageRef);
      if (release && releaseStarted.has(imageRef)) {
        yield* Deferred.succeed(release, true);
      }
      releaseStarted.add(imageRef);
    });

    const start = Effect.fnUntraced(function* start(call: Call) {
      let phase = call.binary === "docker" ? call.args[2] : call.args[0];
      if (call.binary === "gh") {
        headStarted = true;
        phase = "head";
      }
      const imageRef = String(
        phase === "inspect" ? call.args[3] : call.args.at(-1)
      );
      if (phase === "inspect") {
        inspectStarted += 1;
      }
      if (headStarted && inspectStarted === names.length) {
        yield* Deferred.succeed(preparing, true);
      }
      if (call.binary === "cp" || phase === "sign") {
        expect(initFinished).toBe(true);
      }
      if (phase === "sign") {
        signStarted += 1;
        if (signStarted === names.length) {
          yield* Deferred.succeed(signing, true);
        }
      }
      if (phase === "create" || phase === "attest") {
        yield* startRelease(call, phase, imageRef);
      }
      return { imageRef, phase };
    });

    const finish = Effect.fnUntraced(function* finish({
      imageRef,
      phase,
    }: Effect.Success<ReturnType<typeof start>>) {
      if (phase === "initialize") {
        yield* Deferred.await(preparing);
        initFinished = true;
      }
      if (phase === "head") {
        yield* Deferred.await(signing);
        headFinished = true;
      }
      if (phase === "sign") {
        yield* Deferred.await(signing);
        if (imageRef === ref("console")) {
          yield* Deferred.await(workerTag);
        }
        signed.add(imageRef);
      }
      if (phase === "inspect") {
        if (imageRef === ref("factory/worker")) {
          yield* Deferred.await(workerTag);
        }
        inspected.add(imageRef);
      }
      const release = releaseGates.get(imageRef);
      if ((phase === "create" || phase === "attest") && release) {
        yield* Deferred.await(release);
      }
    });

    const fake = make(
      Effect.fnUntraced(function* spawn(command) {
        if (command._tag !== "StandardCommand") {
          throw new Error("Expected a single executable");
        }
        const call: Call = {
          args: command.args,
          binary: command.command,
          extendEnv: command.options.extendEnv,
          tufRoot: command.options.env?.TUF_ROOT,
        };
        calls.push(call);
        const started = scenario.concurrent ? yield* start(call) : undefined;
        const reply = scenario.reply?.(call) ?? defaultReply(call);
        const exitCode = ExitCode(reply.exitCode ?? 0);
        const exitStatus = Effect.gen(function* waitForExit() {
          if (started) {
            yield* finish(started);
          }
          return { _tag: "Exited" as const, code: exitCode };
        });
        return makeHandle({
          all: bytes((reply.stdout ?? "") + (reply.stderr ?? "")),
          exitCode: Effect.succeed(exitCode),
          exitStatus,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          pid: ProcessId(1),
          stderr: bytes(reply.stderr ?? ""),
          stdin: Sink.drain,
          stdout: bytes(reply.stdout ?? ""),
          unref: Effect.succeed(Effect.void),
        });
      })
    );
    const exitCode = yield* publish(scenario.args ?? [], {
      GITHUB_REPOSITORY: repo,
      GITHUB_SHA: sha,
      IMAGES_JSON:
        scenario.json ?? encodeImages(names.map((name) => ({ name }))),
      ...(scenario.releaseSha ? { RELEASE_SHA: scenario.releaseSha } : {}),
      RUNNER_TEMP: temp,
    }).pipe(
      Effect.provideService(ChildProcessSpawner, fake),
      Effect.provideService(Console.Console, {
        ...console,
        log: (...args: readonly unknown[]) => {
          logs.push(args.join(" "));
        },
      })
    );
    const files = yield* fs.readDirectory(temp);
    const predicates = yield* Effect.forEach(
      files.filter((file) => file.startsWith("provenance-")).toSorted(),
      (file) => fs.readFileString(path.join(temp, file))
    );
    return { calls, exitCode, files, logs: logs.join("\n"), predicates, temp };
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer)
);

it.live(
  "rejects empty and malformed image lists without spawning commands",
  () =>
    Effect.gen(function* checkInput() {
      const empty = yield* exercise({ names: [] });
      expect(empty).toMatchObject({
        calls: [],
        exitCode: 1,
        logs: "::error::no images to publish",
      });
      const invalid = yield* exercise({ json: '[{"other":"console"}]' });
      expect(invalid).toMatchObject({ calls: [], exitCode: 1 });
      expect(invalid.logs).toContain("::error::IMAGES_JSON must be an array");
    })
);

it.live(
  "overlaps preparation and signing, then tags and attests each signed image independently",
  () =>
    Effect.gen(function* checkPublish() {
      const { calls, exitCode, logs, predicates, temp } = yield* exercise({
        concurrent: true,
      });
      expect(exitCode).toBe(0);
      expect(calls).toContainEqual({
        args: ["initialize"],
        binary: "cosign",
        extendEnv: true,
        tufRoot: path.join(temp, "tuf-seed"),
      });
      const lookups = calls.filter(({ binary }) => binary === "gh");
      expect(lookups).toHaveLength(1);
      for (const lookup of lookups) {
        expect(lookup.args).toStrictEqual([
          "api",
          `repos/${repo}/git/ref/heads/main`,
          "--jq",
          ".object.sha",
        ]);
      }
      for (const [name, slug] of [
        ["factory/worker", "factory-worker"],
        ["console", "console"],
      ] as const) {
        const root = path.join(temp, `tuf-${slug}`);
        const predicate = path.join(temp, `provenance-${slug}.json`);
        expect(calls).toContainEqual({
          args: ["-R", path.join(temp, "tuf-seed"), root],
          binary: "cp",
          extendEnv: true,
          tufRoot: undefined,
        });
        expect(calls).toContainEqual({
          args: ["sign", "--yes", ref(name)],
          binary: "cosign",
          extendEnv: true,
          tufRoot: root,
        });
        const release = calls.filter(
          ({ args }) => args.includes(ref(name)) && args[0] !== "sign"
        );
        expect(release).toHaveLength(3);
        expect(release).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              args: [
                "buildx",
                "imagetools",
                "create",
                "--tag",
                `${image(name)}:sha-1234567`,
                "--tag",
                `${image(name)}:latest`,
                ref(name),
              ],
              binary: "docker",
            }),
            expect.objectContaining({
              args: [
                "buildx",
                "imagetools",
                "inspect",
                ref(name),
                "--format",
                "{{ json .Provenance.SLSA }}",
              ],
              binary: "docker",
            }),
            expect.objectContaining({
              args: [
                "attest",
                "--yes",
                "--type",
                "slsaprovenance1",
                "--predicate",
                predicate,
                ref(name),
              ],
              binary: "cosign",
              tufRoot: root,
            }),
          ])
        );
      }
      expect(predicates).toStrictEqual([provenance, provenance]);
      expect(logs).not.toContain(provenance.trim());
      expect(logs).toContain(
        "::group::publish factory/worker\ncosign sign output\ndocker buildx output\ninspect diagnostics\ncosign attest output\n::endgroup::"
      );
      expect(logs.indexOf("::group::publish factory/worker")).toBeLessThan(
        logs.indexOf("::group::publish console")
      );
    })
);

it.live.each([
  {
    head: { stdout: "new-main-head\n" },
    notice: `::notice::main is at new-main-head, not ${sha}; latest stays put`,
  },
  {
    head: { exitCode: 22, stderr: "head lookup failed\n" },
    notice:
      "head lookup failed\n::notice::could not verify main head; latest stays put",
  },
])("keeps latest in place for head response $head", ({ head, notice }) =>
  Effect.gen(function* checkLatest() {
    const result = yield* exercise({
      names: ["console"],
      reply: ({ binary }) => (binary === "gh" ? head : undefined),
    });
    expect(result.exitCode).toBe(0);
    expect(result.logs).toContain(notice);
    expect(
      result.calls.find(({ args }) => args[2] === "create")?.args
    ).toStrictEqual([
      "buildx",
      "imagetools",
      "create",
      "--tag",
      `${image("console")}:sha-1234567`,
      ref("console"),
    ]);
  })
);

it.live(
  "reports missing and invalid staged digests without spawning commands when none are valid",
  () =>
    Effect.gen(function* checkDigests() {
      const result = yield* exercise({ digests: { console: `${digest} \n` } });
      expect(result.exitCode).toBe(1);
      expect(result.calls).toStrictEqual([]);
      expect(result.logs).toContain(
        "::error::missing staged digest for factory/worker"
      );
      expect(result.logs).toContain(
        `::error::invalid staged digest for console: ${digest} `
      );
    })
);

it.live("only prepares and publishes siblings with valid staged digests", () =>
  Effect.gen(function* checkPartialDigests() {
    const result = yield* exercise({ digests: { console: digest } });
    expect(result.exitCode).toBe(1);
    expect(
      result.calls.filter(({ args }) => args.includes(ref("factory/worker")))
    ).toStrictEqual([]);
    expect(
      result.calls.find(({ args }) => args[2] === "create")?.args.at(-1)
    ).toBe(ref("console"));
    expect(result.logs).toContain(
      "::error::missing staged digest for factory/worker"
    );
  })
);

it.live(
  "preserves the initialization error without copying roots or releasing images",
  () =>
    Effect.gen(function* checkInitFailure() {
      const result = yield* exercise({
        reply: ({ args }) =>
          args[0] === "initialize"
            ? { exitCode: 19, stderr: "init refused\n" }
            : undefined,
      });
      expect(result.exitCode).toBe(19);
      expect(result.logs).toContain("init refused");
      expect(
        result.calls.filter(
          ({ binary, args }) =>
            binary === "cp" ||
            args[0] === "sign" ||
            args[0] === "attest" ||
            args[2] === "create"
        )
      ).toStrictEqual([]);
    })
);

it.live(
  "keeps signing failures in input order and still releases a signed sibling",
  () =>
    Effect.gen(function* checkSignFailure() {
      const result = yield* exercise({
        names: ["factory/worker", "console", "photos"],
        reply: ({ args }) => {
          if (args[0] === "sign" && args[2] === ref("factory/worker")) {
            return { exitCode: 17, stderr: "sign refused\n" };
          }
          return args[0] === "sign" && args[2] === ref("console")
            ? { exitCode: 8 }
            : undefined;
        },
      });
      expect(result.exitCode).toBe(17);
      expect(result.logs).toContain(
        "::group::publish factory/worker\nsign refused\n::endgroup::\n::error::publish factory/worker failed during signing (exit 17)\n::group::publish console"
      );
      expect(
        result.calls
          .filter(({ args }) => args[2] === "create" || args[0] === "attest")
          .map(({ args }) => args.at(-1))
      ).toStrictEqual([ref("photos"), ref("photos")]);
    })
);

it.live(
  "stops only the failed release and preserves the inspect exit code",
  () =>
    Effect.gen(function* checkReleaseFailure() {
      const result = yield* exercise({
        reply: ({ args }) =>
          args[2] === "inspect" && args[3] === ref("factory/worker")
            ? { exitCode: 29, stderr: "inspect refused\n", stdout: "partial" }
            : undefined,
      });
      expect(result.exitCode).toBe(29);
      expect(
        result.calls.find(
          ({ args }) =>
            args[2] === "create" && args.at(-1) === ref("factory/worker")
        )
      ).toBeDefined();
      expect(result.logs).toContain(
        "inspect refused\n::endgroup::\n::error::publish factory/worker failed (exit 29)"
      );
      expect(
        result.calls
          .filter(({ args }) => args[0] === "attest")
          .map(({ args }) => args.at(-1))
      ).toStrictEqual([ref("console")]);
      expect(result.predicates).toStrictEqual([provenance, "partial"]);
    })
);

it.live(
  "tags the triggering CI commit rather than the release workflow HEAD",
  () =>
    Effect.gen(function* checkReleaseSha() {
      const releaseSha = "b".repeat(40);
      const result = yield* exercise({
        names: ["console"],
        releaseSha,
        reply: ({ binary }) =>
          binary === "gh" ? { stdout: `${releaseSha}\n` } : undefined,
      });
      expect(result.exitCode).toBe(0);
      expect(
        result.calls.find(({ args }) => args[2] === "create")?.args
      ).toContain(`${image("console")}:sha-bbbbbbb`);
      expect(
        result.calls.find(({ args }) => args[2] === "create")?.args
      ).toContain(`${image("console")}:latest`);
    })
);

it.live(
  "preserves tag error precedence when tagging and attestation both fail",
  () =>
    Effect.gen(function* checkTagFailure() {
      const result = yield* exercise({
        names: ["console"],
        reply: ({ args }) => {
          if (args[2] === "create") {
            return { exitCode: 33, stderr: "tag refused\n" };
          }
          return args[0] === "attest"
            ? { exitCode: 34, stderr: "attest refused\n" }
            : undefined;
        },
      });
      expect(result.exitCode).toBe(33);
      expect(result.logs).toContain(
        "tag refused\ninspect diagnostics\nattest refused"
      );
    })
);

it.live(
  "dry-run logs the plan without spawning or writing publish artifacts",
  () =>
    Effect.gen(function* checkDryRun() {
      const result = yield* exercise({
        args: ["--dry-run"],
        names: ["console"],
      });
      expect(result).toMatchObject({
        calls: [],
        exitCode: 0,
        files: ["staged"],
      });
      for (const planned of [
        'cosign "initialize"',
        'cp "-R"',
        'cosign "sign" "--yes"',
        'gh "api"',
        "latest would move only if main head matches",
        'docker "buildx" "imagetools" "create"',
        'docker "buildx" "imagetools" "inspect"',
        'cosign "attest" "--yes"',
      ]) {
        expect(result.logs).toContain(planned);
      }
    })
);
