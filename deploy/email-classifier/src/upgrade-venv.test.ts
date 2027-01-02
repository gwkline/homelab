import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Console, Effect, FileSystem, Layer } from "effect";

import { build, compare, promote, rollback } from "./upgrade-venv.ts";

const name = "venv-next";
const python = "/state/venv-next/bin/python";
const execArgs = [
  "-n",
  "email-agent",
  "exec",
  "email-classifier-venv-upgrade",
  "--",
];
const waitArgs = [
  "-n",
  "email-agent",
  "wait",
  "--for=condition=Ready",
  "pod/email-classifier-venv-upgrade",
  "--timeout=5m",
];
const report = {
  matched: 2,
  max_prob_diff: 0.005,
  mismatches: 0,
  model_version: "v4",
  neural: true,
  ok: true,
  total: 2,
};
const reportJson = JSON.stringify(report);
const reply = (stdout = "", exitCode = 0) => ({
  command: "kubectl" as const,
  exitCode,
  stderr: "",
  stdout,
});
const succeeds = (count: number) =>
  Array.from({ length: count }, () => reply());

const setup = (...results: ReturnType<typeof reply>[]) => {
  const script = makeProcessScript();
  script.results.push(...results);
  const log = vi.fn();
  const run = <
    A,
    E,
    R extends Effect.Services<ReturnType<typeof build>> | FileSystem.FileSystem,
  >(
    effect: Effect.Effect<A, E, R>
  ) =>
    effect.pipe(
      Effect.provide(Layer.merge(makeProcessFake(script), NodeServices.layer)),
      Effect.provideService(Console.Console, { ...console, log })
    );
  return { log, run, script };
};

describe("venv upgrade", () => {
  it.effect(
    "builds and verifies a new CPU venv without using the active path",
    () =>
      Effect.gen(function* buildsCandidate() {
        const { run, script } = setup(
          ...succeeds(7),
          reply("transformers 5.25.0\nmodel loaded: v4\n")
        );
        yield* run(build(name));
        expect(script.calls.map(({ args }) => args)).toEqual([
          waitArgs,
          ...[
            ["mkdir", "--", "/state/venv-next"],
            ["python3", "-m", "venv", "/state/venv-next"],
            [
              "env",
              "TMPDIR=/var/tmp",
              "/state/venv-next/bin/pip",
              "install",
              "--no-cache-dir",
              "--upgrade",
              "pip",
            ],
            [
              "sh",
              "-ec",
              expect.stringContaining("https://download.pytorch.org/whl/cpu"),
              "sh",
              "/state/venv-next/bin/pip",
            ],
            [
              "env",
              "TMPDIR=/var/tmp",
              "/state/venv-next/bin/pip",
              "install",
              "--no-cache-dir",
              "-r",
              "/scripts/requirements.txt",
              "httpx==0.28.1",
            ],
            [python, "-m", "pip", "check"],
            [
              python,
              "-c",
              expect.stringContaining(
                'joblib.load("/state/ec-home/artifacts/model/model.joblib")'
              ),
            ],
          ].map((args) => [...execArgs, ...args]),
        ]);
        expect(script.calls.at(-1)?.args.at(-1)).toContain(
          'Version("5.25.0") <= installed < Version("6")'
        );
      })
  );

  it.effect.each([
    "",
    "venv",
    "venv-../old",
    "/state/venv-next",
    "venv-next\n",
  ])("rejects invalid name %j before contacting Kubernetes", (invalid) =>
    Effect.gen(function* rejectsInvalidNames() {
      const { run, script } = setup();
      for (const operation of [
        build(invalid),
        compare(invalid, ""),
        promote(invalid),
        rollback(invalid),
        promote(name, invalid),
      ]) {
        yield* Effect.flip(run(operation));
      }
      expect(script.calls).toEqual([]);
    })
  );

  it.effect.each([
    [1, "may already exist"],
    [6, "failed pip check"],
    [7, "failed transformers version or compatibility checks"],
  ] as const)("stops when build step %i fails", ([step, message]) =>
    Effect.gen(function* stopsFailedBuild() {
      const { run, script } = setup(...succeeds(step), reply("", 1));
      const error = yield* Effect.flip(run(build(name)));
      expect(error.message).toContain(message);
      expect(script.calls).toHaveLength(step + 1);
    })
  );

  it.effect(
    "streams the worker, canary and golden through stdin and cleans up after comparison",
    () =>
      Effect.gen(function* comparesGolden() {
        const { log, run, script } = setup(
          ...succeeds(5),
          reply(reportJson),
          reply()
        );
        yield* run(compare(name, import.meta.filename, 0.02, true));
        const [wait, prepare, api, canary, golden, probe, cleanup] =
          script.calls;
        expect(wait?.args).toEqual(waitArgs);
        expect(prepare?.args).toEqual([
          ...execArgs,
          "mkdir",
          "-m",
          "700",
          "--",
          "/tmp/canary",
        ]);
        expect(api?.stdin).toContain("async def lifespan");
        expect(canary?.stdin).toContain("with TestClient");
        expect(golden?.stdin).toContain("streams the worker");
        expect(golden?.args).toContain("-i");
        expect(probe?.args).toEqual([
          ...execArgs,
          "env",
          "HF_HUB_OFFLINE=1",
          "TRANSFORMERS_OFFLINE=1",
          "EMAIL_CLASSIFIER_HOME=/state/ec-home",
          "NEURAL_MODEL_DIR=/neural-state/neural-model-v4",
          python,
          "-B",
          "/tmp/canary/canary_compare.py",
          "--api",
          "/tmp/canary/main.py",
          "--golden",
          "/tmp/canary/golden.jsonl",
          "--max-prob-diff",
          "0.02",
          "--require-neural",
        ]);
        expect(cleanup?.args).toEqual([
          ...execArgs,
          "rm",
          "-rf",
          "--",
          "/tmp/canary",
        ]);
        expect(log).toHaveBeenCalledWith(reportJson);
      })
  );

  it.effect.each([
    reply(
      JSON.stringify({ ...report, matched: 1, mismatches: 1, ok: false }),
      1
    ),
    reply(JSON.stringify({ ...report, max_prob_diff: 0.03 })),
    reply(JSON.stringify({ ...report, neural: false })),
    reply(JSON.stringify({ ...report, matched: 0, total: 0 })),
    reply("not JSON"),
  ])("fails comparison and cleans up for result %j", (result) =>
    Effect.gen(function* rejectsFailedReport() {
      const { run, script } = setup(...succeeds(5), result, reply());
      yield* Effect.flip(run(compare(name, import.meta.filename, 0.01, true)));
      expect(script.calls.at(-1)?.args).toEqual([
        ...execArgs,
        "rm",
        "-rf",
        "--",
        "/tmp/canary",
      ]);
    })
  );

  it.effect("rejects empty golden files before contacting Kubernetes", () =>
    Effect.scoped(
      Effect.gen(function* rejectsEmptyGolden() {
        const fs = yield* FileSystem.FileSystem;
        const empty = yield* fs.makeTempFileScoped();
        const { run, script } = setup();
        const error = yield* Effect.flip(run(compare(name, empty)));
        expect(error.message).toContain("non-empty JSONL file");
        expect(script.calls).toEqual([]);
      })
    ).pipe(Effect.provide(NodeServices.layer))
  );

  it.effect("cleans up after an upload fails without running the canary", () =>
    Effect.gen(function* cleansUpFailedUpload() {
      const { run, script } = setup(...succeeds(2), reply("", 1), reply());
      yield* Effect.flip(run(compare(name, import.meta.filename)));
      expect(script.calls).toHaveLength(4);
      expect(script.calls.at(-1)?.args).toEqual([
        ...execArgs,
        "rm",
        "-rf",
        "--",
        "/tmp/canary",
      ]);
    })
  );

  it.effect(
    "checks the candidate before promoting and restarts only after switching",
    () =>
      Effect.gen(function* promotesThenRestarts() {
        const { log, run, script } = setup(
          ...succeeds(4),
          reply("Previous venv: venv-old\n"),
          ...succeeds(2)
        );
        yield* run(promote(name, "venv-old", true));
        expect(script.calls.map(({ args }) => args)).toEqual([
          waitArgs,
          [
            ...execArgs,
            "sh",
            "-ec",
            expect.stringContaining('test -x "$1/bin/python"'),
            "sh",
            "/state/venv-next",
          ],
          [...execArgs, python, "-m", "pip", "check"],
          [
            ...execArgs,
            python,
            "-c",
            expect.stringContaining(
              'Version("5.25.0") <= installed < Version("6")'
            ),
          ],
          [
            ...execArgs,
            "sh",
            "-ec",
            expect.stringContaining('ln -sfnT -- "$1" venv'),
            "sh",
            name,
            "venv-old",
          ],
          [
            "-n",
            "email-agent",
            "rollout",
            "restart",
            "deployment/email-classifier",
          ],
          [
            "-n",
            "email-agent",
            "rollout",
            "status",
            "deployment/email-classifier",
            "--timeout=10m",
          ],
        ]);
        expect(log).toHaveBeenCalledWith("Previous venv: venv-old");
      })
  );

  it.effect.each([1, 2, 3, 4])(
    "does not restart after promotion step %i fails",
    (step) =>
      Effect.gen(function* stopsFailedPromotion() {
        const { run, script } = setup(...succeeds(step), reply("", 1));
        yield* Effect.flip(run(promote(name, "venv-old", true)));
        expect(script.calls).toHaveLength(step + 1);
        expect(script.calls.some(({ args }) => args.includes("rollout"))).toBe(
          false
        );
      })
  );

  it.effect(
    "rolls back to a preserved venv without enforcing the new version or restarting by default",
    () =>
      Effect.gen(function* rollsBack() {
        const { log, run, script } = setup(...succeeds(3));
        yield* run(rollback("venv-old"));
        expect(script.calls.map(({ args }) => args)).toEqual([
          waitArgs,
          [
            ...execArgs,
            "sh",
            "-ec",
            expect.stringContaining('test -x "$1/bin/python"'),
            "sh",
            "/state/venv-old",
          ],
          [
            ...execArgs,
            "sh",
            "-ec",
            expect.stringContaining('ln -sfnT -- "$1" venv'),
            "sh",
            "venv-old",
            "",
          ],
        ]);
        expect(log).toHaveBeenLastCalledWith(
          expect.stringContaining("rollout restart deployment/email-classifier")
        );
      })
  );

  it.effect.each([
    {
      expected: "kubectl",
      kubeconfig: undefined,
    },
    {
      expected: "kubectl",
      kubeconfig: "",
    },
    {
      expected: `KUBECONFIG='/tmp/my configs/owner'"'"'s config:/tmp/second' kubectl`,
      kubeconfig: "/tmp/my configs/owner's config:/tmp/second",
    },
  ])("prints a deferred restart using $expected", ({ expected, kubeconfig }) =>
    Effect.gen(function* printsKubeconfig() {
      const { log, run } = setup(...succeeds(3));
      vi.stubEnv("KUBECONFIG", kubeconfig);
      try {
        yield* run(rollback("venv-old"));
        expect(log).toHaveBeenLastCalledWith(
          `Restart when ready: ${expected} -n email-agent rollout restart deployment/email-classifier`
        );
      } finally {
        vi.unstubAllEnvs();
      }
    })
  );

  it.effect(
    "preserves the original directory, refuses a backup collision and switches back via a symlink",
    () =>
      Effect.scoped(
        Effect.gen(function* switchesRealDirectories() {
          const fs = yield* FileSystem.FileSystem;
          const state = yield* fs.makeTempDirectoryScoped();
          const { run, script } = setup(...succeeds(5));
          yield* run(promote(name, "venv-old"));
          const command = script.calls.at(-1)?.args[7];
          if (command === undefined) {
            throw new Error("Missing switch script");
          }
          const switchTo = (target: string, backup: string) =>
            spawnSync(
              "sh",
              [
                "-ec",
                command.replace("cd /state", 'cd "$3"'),
                "sh",
                target,
                backup,
                state,
              ],
              { encoding: "utf-8" }
            );
          const active = `${state}/venv`;
          const saved = `${state}/venv-old`;
          yield* fs.makeDirectory(active);
          yield* fs.makeDirectory(saved);
          yield* fs.makeDirectory(`${state}/${name}`);
          yield* fs.writeFileString(`${active}/original`, "original");
          expect(switchTo(name, "").status).toBe(1);
          expect(switchTo(name, "venv-old").status).toBe(1);
          expect(yield* fs.readFileString(`${active}/original`)).toBe(
            "original"
          );
          yield* fs.remove(saved);
          expect(switchTo(name, "venv-old")).toMatchObject({
            status: 0,
            stdout: "Previous venv: venv-old\n",
          });
          expect(yield* fs.readLink(active)).toBe(name);
          expect(yield* fs.readFileString(`${saved}/original`)).toBe(
            "original"
          );
          expect(switchTo("venv-old", "")).toMatchObject({
            status: 0,
            stdout: `Previous venv: ${name}\n`,
          });
          expect(yield* fs.readLink(active)).toBe("venv-old");
          expect(yield* fs.readFileString(`${active}/original`)).toBe(
            "original"
          );
        })
      ).pipe(Effect.provide(NodeServices.layer))
  );
});

const server = fileURLToPath(new URL("../base/api/main.py", import.meta.url));
const canary = fileURLToPath(new URL("canary_compare.py", import.meta.url));
const harness = `
import io, os, runpy, sys, tempfile, types
from pathlib import Path

try:
    import joblib
except ImportError as exc:
    sys.exit(f"{exc}; install deploy/email-classifier/requirements-test.txt in a Python venv and activate it")

class Encoder:
    def __init__(self, path):
        assert os.environ["HF_HUB_OFFLINE"] == "1"
        assert os.environ["TRANSFORMERS_OFFLINE"] == "1"
        assert Path(path).is_dir()

    def encode(self, texts, **kwargs):
        assert texts[0].startswith("From: fake@example.com")
        return [[1]]

class Classifier:
    classes_ = ["archive", "mark-read", "respond"]

    def predict_proba(self, embeddings):
        assert embeddings == [[1]]
        return [[0.9, 0.04, 0.06]]

fixtures = types.ModuleType("fixture_model")
Classifier.__module__ = fixtures.__name__
fixtures.Classifier = Classifier
sys.modules[fixtures.__name__] = fixtures
embedder = types.ModuleType("sentence_transformers")
embedder.SentenceTransformer = Encoder
sys.modules["sentence_transformers"] = embedder
script, server, mode, *flags = sys.argv[1:]
with tempfile.TemporaryDirectory() as directory:
    os.environ["EMAIL_CLASSIFIER_HOME"] = directory
    os.environ["NEURAL_MODEL_DIR"] = str(Path(directory) / "absent")
    model = Path(directory) / "artifacts" / "model"
    (model / "embedding-model").mkdir(parents=True)
    joblib.dump({"version": "golden-fixture", "clf": Classifier()}, model / "model.joblib")
    sys.argv = [script, "--api", server, *flags]
    if mode == "file":
        golden = Path(directory) / "golden.jsonl"
        golden.write_text(sys.stdin.read(), encoding="utf-8")
        sys.argv.extend(["--golden", str(golden)])
    else:
        sys.stdin = io.StringIO(sys.stdin.read())
    runpy.run_path(script, run_name="__main__")
`;

const goldenRow = {
  from: "fake@example.com",
  label: "archive",
  snippet: "fixture",
  subject: "fixture",
};
const predictions = { archive: 0.89, "mark-read": 0.05, respond: 0.06 };

it.each([
  {
    caseName: "label and exact tolerance pass from file",
    flags: [],
    input: `${JSON.stringify({ ...goldenRow, probabilities: predictions })}\n${JSON.stringify(goldenRow)}`,
    matched: 2,
    maxDiff: 0.01,
    mode: "file",
    status: 0,
    total: 2,
  },
  {
    caseName: "label mismatch from stdin",
    flags: [],
    input: JSON.stringify({ ...goldenRow, label: "respond" }),
    matched: 0,
    maxDiff: 0,
    mode: "stdin",
    status: 1,
    total: 1,
  },
  {
    caseName: "probability drift",
    flags: ["--max-prob-diff", "0.009"],
    input: JSON.stringify({ ...goldenRow, probabilities: predictions }),
    matched: 0,
    maxDiff: 0.01,
    mode: "stdin",
    status: 1,
    total: 1,
  },
  {
    caseName: "required neural mode is unavailable",
    flags: ["--require-neural"],
    input: JSON.stringify(goldenRow),
    matched: 1,
    maxDiff: 0,
    mode: "stdin",
    status: 1,
    total: 1,
  },
  {
    caseName: "empty input",
    flags: [],
    input: "\n",
    matched: 0,
    maxDiff: 0,
    mode: "stdin",
    status: 1,
    total: 0,
  },
  {
    caseName: "invalid row",
    flags: [],
    input: "{not-json",
    matched: 0,
    maxDiff: 0,
    mode: "stdin",
    status: 1,
    total: 1,
  },
])(
  "runs the actual offline FastAPI lifespan and prediction route: $caseName",
  ({ input, mode, flags, status, total, matched, maxDiff }) => {
    const result = spawnSync(
      "python3",
      ["-B", "-c", harness, canary, server, mode, ...flags],
      {
        encoding: "utf-8",
        input,
        timeout: 5000,
      }
    );
    if (result.error || !result.stdout) {
      throw new Error(`Python canary failed: ${result.error ?? result.stderr}`);
    }
    expect(result.status, result.stderr).toBe(status);
    expect(JSON.parse(result.stdout), result.stderr).toEqual({
      matched,
      max_prob_diff: maxDiff,
      mismatches: total - matched,
      model_version: "golden-fixture",
      neural: false,
      ok: status === 0,
      total,
    });
  }
);
