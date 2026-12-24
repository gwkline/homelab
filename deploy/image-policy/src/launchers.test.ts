import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Process } from "@homelab/process";
import { ProcessDown } from "@homelab/process/fake";
import { Console, Effect, Layer, Runtime, Sink, Stream } from "effect";
import { layerTest } from "effect/Stdio";
import type { Stdio } from "effect/Stdio";
import { beforeAll, expect } from "vitest";
import { parseAllDocuments } from "yaml";

import { reportFailure } from "./errors.ts";
import { hardenCli, hardenTeardown } from "./harden.ts";
import { postRendererProgram } from "./post-renderer.ts";

const renderer = fileURLToPath(
  new URL("../dist/post-renderer-main.mjs", import.meta.url)
);
const hardener = fileURLToPath(
  new URL("../dist/harden-main.mjs", import.meta.url)
);

beforeAll(() => {
  execFileSync("npm", ["run", "build"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
});

const capture = (append: (text: string) => void) =>
  Sink.forEachArray((batch: readonly (string | Uint8Array)[]) =>
    Effect.sync(() => {
      for (const chunk of batch) {
        append(
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf-8")
        );
      }
    })
  );

const runLauncher = Effect.fnUntraced(function* runLauncher<A, E>(
  program: Effect.Effect<A, E, NodeServices.NodeServices | Process | Stdio>,
  args: readonly string[],
  input: string,
  teardown = Runtime.defaultTeardown
) {
  let stdout = "";
  let stderr = "";
  let status = -1;
  const appendStdout = (text: string) => {
    stdout += text;
  };
  const appendStderr = (text: string) => {
    stderr += text;
  };
  const stdio = layerTest({
    args: Effect.succeed(args),
    stderr: () => capture(appendStderr),
    stdin: Stream.encodeText(Stream.make(input)),
    stdout: () => capture(appendStdout),
  });
  const exit = yield* program.pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, ProcessDown, stdio)),
    Effect.provideService(Console.Console, {
      ...globalThis.console,
      error: (message) => appendStderr(`${String(message)}\n`),
      log: (message) => appendStdout(`${String(message)}\n`),
    }),
    Effect.exit
  );
  teardown(exit, (code) => {
    status = code;
  });
  return { status, stderr, stdout };
});

const render = (input: string) =>
  runLauncher(
    postRendererProgram.pipe(Effect.tapCause(reportFailure)),
    [],
    input
  );

const manifests = (text: string): unknown[] =>
  parseAllDocuments(text).map((document) => {
    expect(document.errors).toEqual([]);
    const value: unknown = document.toJS();
    return value;
  });

const effect = it.live;

effect(
  "round-trips the pinned chart's webhooks through the Helm executable",
  () =>
    Effect.gen(function* roundTrip() {
      const input = readFileSync(
        new URL(
          "../tests/policy-controller-0.10.8-webhooks.yaml",
          import.meta.url
        ),
        "utf-8"
      );
      const rendered = spawnSync(renderer, { encoding: "utf-8", input });
      expect(rendered.error).toBeUndefined();
      expect(rendered.status).toBe(0);
      expect(rendered.stderr).toBe("");
      const hardened = manifests(rendered.stdout);
      expect(hardened).toHaveLength(2);
      expect(hardened).toEqual(
        manifests(
          input.replace(
            "    reinvocationPolicy: IfNeeded",
            [
              "    reinvocationPolicy: IfNeeded",
              "    matchConditions:",
              "      - name: exclude-status-updates",
              "        expression: \"!has(request.subResource) || request.subResource != 'status'\"",
            ].join("\n")
          )
        )
      );
      const again = yield* render(rendered.stdout);
      expect(again.status).toBe(0);
      expect(again.stderr).toBe("");
      expect(manifests(again.stdout)).toEqual(hardened);
    })
);

effect.each([
  {
    error: "Expected exactly one Sigstore workload mutating webhook",
    input: "",
    name: "empty input",
  },
  {
    error: "The rendered manifests are not valid YAML",
    input: "kind: [",
    name: "invalid YAML",
  },
])(
  "the renderer rejects $name without writing a manifest",
  ({ input, error }) =>
    Effect.gen(function* rejectRender() {
      const result = yield* render(input);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(error);
    })
);

effect.each([
  { args: [], name: "omitted", smoke: true },
  { args: ["--kubeconfig"], name: "valueless" },
  { args: ["--kubeconfig="], name: "empty" },
  {
    args: ["--kubeconfig", "--server", "https://invalid.example"],
    name: "missing before another flag",
  },
])(
  "rejects an invalid explicit kubeconfig ($name) without kubectl",
  ({ args, smoke }) =>
    Effect.gen(function* rejectKubeconfig() {
      const result = smoke
        ? spawnSync(process.execPath, [hardener, ...args], {
            encoding: "utf-8",
            env: { ...process.env, KUBECONFIG: "/not-used", PATH: "" },
          })
        : yield* runLauncher(hardenCli, args, "", hardenTeardown);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--kubeconfig");
      expect(result.stderr).not.toContain("kubectl operation failed");
    })
);
