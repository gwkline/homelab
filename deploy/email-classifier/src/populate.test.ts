import { NodeServices } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import type { ProcessError } from "@homelab/process/errors";
import { processError } from "@homelab/process/errors";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Console, Effect, Layer } from "effect";

import { populate } from "./populate.ts";

const pod = "email-classifier-populate";
const pip = "/state/venv/bin/pip";
const artifactDir = "/state/ec-home/artifacts";
const archive = "/state/incoming/model.tgz";
const model = import.meta.filename;
const reply = (stdout = "", exitCode = 0) => ({
  command: "kubectl" as const,
  exitCode,
  stderr: "",
  stdout,
});

const setup = (...results: ReturnType<typeof reply>[]) => {
  const script = makeProcessScript();
  script.results.push(...results);
  const upload = vi.fn(() => Effect.void);
  const log = vi.fn();
  const run = (
    path = model,
    stream: (
      path: string,
      size: bigint
    ) => Effect.Effect<void, ProcessError> = upload
  ) =>
    populate(path, stream).pipe(
      Effect.provide(Layer.merge(makeProcessFake(script), NodeServices.layer)),
      Effect.provideService(Console.Console, { ...console, log })
    );
  return { log, run, script, upload };
};

describe("populate", () => {
  it.effect(
    "waits for the pod, installs the CPU venv, uploads, extracts and verifies the model",
    () =>
      Effect.gen(function* bootstrapsModel() {
        const { log, run, script, upload } = setup(
          ...Array.from({ length: 9 }, () => reply()),
          reply("model loaded: test-version\n")
        );
        upload.mockImplementation(() => {
          expect(script.calls).toHaveLength(6);
          return Effect.void;
        });
        yield* run();
        expect(upload).toHaveBeenCalledExactlyOnceWith(
          model,
          expect.any(BigInt)
        );
        expect(script.calls.map(({ args }) => args)).toEqual([
          [
            "-n",
            "email-agent",
            "wait",
            "--for=condition=Ready",
            `pod/${pod}`,
            "--timeout=5m",
          ],
          ...[
            ["mkdir", "-p", "/state/incoming"],
            ["python3", "-m", "venv", "/state/venv"],
            [pip, "install", "--no-cache-dir", "--upgrade", "pip"],
            [
              pip,
              "install",
              "--no-cache-dir",
              "torch",
              "--index-url",
              "https://download.pytorch.org/whl/cpu",
            ],
            [
              pip,
              "install",
              "--no-cache-dir",
              "-r",
              "/scripts/requirements.txt",
            ],
            ["mkdir", "-p", artifactDir],
            ["tar", "-xzf", archive, "-C", artifactDir],
            ["rm", "-f", archive],
            [
              "/state/venv/bin/python",
              "-c",
              expect.stringContaining(
                `joblib.load("${artifactDir}/model/model.joblib")`
              ),
            ],
          ].map((args) => ["-n", "email-agent", "exec", pod, "--", ...args]),
        ]);
        for (const i of [0, 3, 4, 5, 7]) {
          expect(script.calls[i]?.timeoutMs).toBeGreaterThan(30_000);
        }
        expect(log).toHaveBeenCalledWith("model loaded: test-version");
        expect(log).toHaveBeenLastCalledWith("POPULATE_DONE");
      })
  );

  it.effect.each(["", import.meta.dirname])(
    "rejects unusable model path %j before contacting the pod",
    (path) =>
      Effect.gen(function* rejectsPath() {
        const { run, script, upload } = setup();
        yield* Effect.flip(run(path));
        expect(script.calls).toEqual([]);
        expect(upload).not.toHaveBeenCalled();
      })
  );

  it.effect("does not upload after torch installation fails", () =>
    Effect.gen(function* rejectsInstall() {
      const { log, run, script, upload } = setup(
        reply(),
        reply(),
        reply(),
        reply(),
        reply("", 1)
      );
      const error = yield* Effect.flip(run());
      expect(error.message).toContain("kubectl exited with code 1");
      expect(script.calls).toHaveLength(5);
      expect(upload).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalledWith("POPULATE_DONE");
    })
  );

  it.effect("does not extract an archive after a failed upload", () =>
    Effect.gen(function* rejectsUpload() {
      const { log, run, script } = setup(
        ...Array.from({ length: 6 }, () => reply())
      );
      const upload = vi.fn(() =>
        Effect.fail(processError("io", "upload failed"))
      );
      const error = yield* Effect.flip(run(model, upload));
      expect(error.message).toBe("upload failed");
      expect(script.calls).toHaveLength(6);
      expect(log).not.toHaveBeenCalledWith("POPULATE_DONE");
    })
  );

  it.effect(
    "does not announce completion if joblib cannot load the model",
    () =>
      Effect.gen(function* rejectsInvalidModel() {
        const { log, run, script } = setup(
          ...Array.from({ length: 9 }, () => reply()),
          reply("", 1)
        );
        const error = yield* Effect.flip(run());
        expect(error.message).toContain("kubectl exited with code 1");
        expect(script.calls).toHaveLength(10);
        expect(log).not.toHaveBeenCalledWith("POPULATE_DONE");
      })
  );
});
