import { fileURLToPath } from "node:url";

import { expectSuccess, Process } from "@homelab/process";
import { Console, Data, Effect, FileSystem, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";

const pod = "email-classifier-venv-upgrade";
const namespaceArgs = ["-n", "email-agent"];
const deployment = "deployment/email-classifier";
const installTimeout = 30 * 60 * 1000;
const scratch = "/tmp/canary";
const apiFile = fileURLToPath(new URL("../base/api/main.py", import.meta.url));
const canaryFile = fileURLToPath(new URL("canary_compare.py", import.meta.url));
const venvPattern = /^venv-[a-zA-Z0-9._-]+$/u;
const versionCheck = [
  "from importlib.metadata import version",
  "from packaging.version import Version",
  'installed = Version(version("transformers"))',
  'if not Version("5.25.0") <= installed < Version("6"):',
  '    raise SystemExit(f"transformers {installed} is outside >=5.25.0,<6")',
  "print(f'transformers {installed}')",
].join("\n");

class UpgradeError extends Data.TaggedError("UpgradeError")<{
  readonly message: string;
}> {}

const validateName = (name: string) =>
  // The final `$` also matches before a trailing newline.
  venvPattern.exec(name)?.[0] === name
    ? Effect.succeed(`/state/${name}`)
    : Effect.fail(
        new UpgradeError({ message: "Expected a venv-<name> directory name" })
      );

const connect = Effect.fnUntraced(function* connect() {
  const process = yield* Process;
  const run = (args: readonly string[], timeoutMs?: number, stdin?: string) =>
    process.run({
      args: [...namespaceArgs, ...args],
      command: "kubectl",
      stdin,
      timeoutMs,
    });
  const exec = (args: readonly string[], timeoutMs?: number) =>
    run(["exec", pod, "--", ...args], timeoutMs).pipe(
      Effect.flatMap(expectSuccess)
    );
  yield* run(
    ["wait", "--for=condition=Ready", `pod/${pod}`, "--timeout=5m"],
    310_000
  ).pipe(Effect.flatMap(expectSuccess));
  return { exec, run };
});

type Operator = Effect.Success<ReturnType<typeof connect>>;

const verifyVenv = Effect.fnUntraced(function* verifyVenv(
  { exec }: Operator,
  python: string,
  check = versionCheck
) {
  yield* exec([python, "-m", "pip", "check"]).pipe(
    Effect.mapError(
      () => new UpgradeError({ message: "Candidate venv failed pip check" })
    )
  );
  const { stdout } = yield* exec([python, "-c", check], installTimeout).pipe(
    Effect.mapError(
      () =>
        new UpgradeError({
          message:
            "Candidate venv failed transformers version or compatibility checks",
        })
    )
  );
  yield* Console.log(stdout.trimEnd());
});

export const build = Effect.fnUntraced(function* build(name: string) {
  const path = yield* validateName(name);
  const operator = yield* connect();
  const { exec } = operator;
  yield* exec(["mkdir", "--", path]).pipe(
    Effect.mapError(
      () =>
        new UpgradeError({
          message: `Cannot create ${path}; it may already exist. Choose an unused name.`,
        })
    )
  );
  yield* exec(["python3", "-m", "venv", path]);
  const pip = `${path}/bin/pip`;
  yield* exec(
    [
      "env",
      "TMPDIR=/var/tmp",
      pip,
      "install",
      "--no-cache-dir",
      "--upgrade",
      "pip",
    ],
    installTimeout
  );
  yield* exec(
    [
      "sh",
      "-ec",
      'torch=$(grep "^torch==" /scripts/requirements.txt); TMPDIR=/var/tmp exec "$1" install --no-cache-dir "$torch" --index-url https://download.pytorch.org/whl/cpu',
      "sh",
      pip,
    ],
    installTimeout
  );
  yield* exec(
    [
      "env",
      "TMPDIR=/var/tmp",
      pip,
      "install",
      "--no-cache-dir",
      "-r",
      "/scripts/requirements.txt",
      "httpx==0.28.1",
    ],
    installTimeout
  );
  yield* verifyVenv(
    operator,
    `${path}/bin/python`,
    [
      versionCheck,
      "import fastapi, httpx, joblib, numpy, sklearn, torch, uvicorn",
      "from sentence_transformers import SentenceTransformer",
      "from transformers import AutoModelForCausalLM, AutoTokenizer",
      'if torch.version.cuda is not None: raise SystemExit("expected CPU torch")',
      'bundle = joblib.load("/state/ec-home/artifacts/model/model.joblib")',
      'print("model loaded:", bundle["version"])',
    ].join("\n")
  );
});

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const drift = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const reportJson = Schema.fromJsonString(
  Schema.Struct({
    matched: count,
    max_prob_diff: drift,
    mismatches: count,
    model_version: Schema.NullOr(Schema.NonEmptyString),
    neural: Schema.Boolean,
    ok: Schema.Boolean,
    total: count,
  })
);
const decodeReport = Schema.decodeEffect(reportJson);
const encodeReport = Schema.encodeEffect(reportJson);

export const compare = Effect.fnUntraced(function* compare(
  name: string,
  golden: string,
  maxProbDiff = 0.01,
  requireNeural = false
) {
  const path = yield* validateName(name);
  if (!Number.isFinite(maxProbDiff) || maxProbDiff < 0) {
    return yield* new UpgradeError({
      message: "--max-prob-diff must be finite and nonnegative",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(golden);
  if (info.type !== "File" || info.size === 0n) {
    return yield* new UpgradeError({
      message: "--golden must be a non-empty JSONL file",
    });
  }
  const inputs = yield* Effect.all({
    "canary_compare.py": fs.readFileString(canaryFile),
    "golden.jsonl": fs.readFileString(golden),
    "main.py": fs.readFileString(apiFile),
  });
  const { exec, run } = yield* connect();
  yield* Effect.acquireUseRelease(
    exec(["mkdir", "-m", "700", "--", scratch]),
    () =>
      Effect.gen(function* runCanary() {
        for (const file of [
          "main.py",
          "canary_compare.py",
          "golden.jsonl",
        ] as const) {
          yield* run(
            [
              "exec",
              "-i",
              pod,
              "--",
              "sh",
              "-ec",
              'cat > "$1"',
              "sh",
              `${scratch}/${file}`,
            ],
            installTimeout,
            inputs[file]
          ).pipe(Effect.flatMap(expectSuccess));
        }
        const { exitCode, stdout } = yield* run(
          [
            "exec",
            pod,
            "--",
            "env",
            "HF_HUB_OFFLINE=1",
            "TRANSFORMERS_OFFLINE=1",
            "EMAIL_CLASSIFIER_HOME=/state/ec-home",
            "NEURAL_MODEL_DIR=/neural-state/neural-model-v4",
            `${path}/bin/python`,
            "-B",
            `${scratch}/canary_compare.py`,
            "--api",
            `${scratch}/main.py`,
            "--golden",
            `${scratch}/golden.jsonl`,
            "--max-prob-diff",
            String(maxProbDiff),
            ...(requireNeural ? ["--require-neural"] : []),
          ],
          installTimeout
        );
        const report = yield* decodeReport(stdout).pipe(
          Effect.mapError(
            () =>
              new UpgradeError({
                message: "Canary did not return a valid JSON report",
              })
          )
        );
        yield* Console.log(yield* encodeReport(report));
        if (
          exitCode !== 0 ||
          !report.ok ||
          report.total === 0 ||
          report.mismatches !== 0 ||
          report.matched !== report.total ||
          report.max_prob_diff > maxProbDiff ||
          !report.model_version ||
          (requireNeural && !report.neural)
        ) {
          return yield* new UpgradeError({
            message: "Golden prediction comparison failed",
          });
        }
      }),
    () => exec(["rm", "-rf", "--", scratch]).pipe(Effect.asVoid)
  );
});

const verifyTarget =
  'test -d "$1" && test ! -L "$1" && test -x "$1/bin/python"';
const switchVenv = [
  "cd /state",
  "if [ -L venv ]; then",
  "  previous=$(readlink venv)",
  'elif [ -d venv ] && [ "$2" != "" ]; then',
  '  if [ -e "$2" ] || [ -L "$2" ]; then exit 1; fi',
  '  mv -T -- venv "$2"',
  '  if ! ln -sfnT -- "$1" venv; then mv -T -- "$2" venv; exit 1; fi',
  '  printf "Previous venv: %s\\n" "$2"',
  "  exit 0",
  'elif [ "$2" != "" ] || [ -e venv ]; then',
  "  exit 1",
  "else",
  '  previous="(none)"',
  "fi",
  'ln -sfnT -- "$1" venv',
  'printf "Previous venv: %s\\n" "$previous"',
].join("\n");

const activate = Effect.fnUntraced(function* activate(
  { exec, run }: Operator,
  name: string,
  backup: string,
  restart: boolean
) {
  const { stdout } = yield* exec([
    "sh",
    "-ec",
    switchVenv,
    "sh",
    name,
    backup,
  ]).pipe(
    Effect.mapError(
      () =>
        new UpgradeError({
          message:
            "Could not switch /state/venv; check the active path and choose an unused backup name for promotion",
        })
    )
  );
  yield* Console.log(stdout.trimEnd());
  if (restart) {
    yield* run(["rollout", "restart", deployment]).pipe(
      Effect.flatMap(expectSuccess)
    );
    yield* run(
      ["rollout", "status", deployment, "--timeout=10m"],
      610_000
    ).pipe(Effect.flatMap(expectSuccess));
  } else {
    const kubeconfig = process.env.KUBECONFIG;
    const kubectl = kubeconfig
      ? `KUBECONFIG='${kubeconfig.replaceAll("'", "'\"'\"'")}' kubectl`
      : "kubectl --kubeconfig ~/kubeconfig-homelab";
    yield* Console.log(
      `Restart when ready: ${kubectl} -n email-agent rollout restart ${deployment}`
    );
  }
});

export const promote = Effect.fnUntraced(function* promote(
  name: string,
  backupName = `venv-before-${name.slice(5)}`,
  restart = false
) {
  const path = yield* validateName(name);
  yield* validateName(backupName);
  if (name === backupName) {
    return yield* new UpgradeError({
      message: "Candidate and backup venv names must differ",
    });
  }
  const operator = yield* connect();
  yield* operator.exec(["sh", "-ec", verifyTarget, "sh", path]);
  yield* verifyVenv(operator, `${path}/bin/python`);
  yield* activate(operator, name, backupName, restart);
});

export const rollback = Effect.fnUntraced(function* rollback(
  name: string,
  restart = false
) {
  const path = yield* validateName(name);
  const operator = yield* connect();
  yield* operator.exec(["sh", "-ec", verifyTarget, "sh", path]);
  yield* activate(operator, name, "", restart);
});

const venvFlag = Flag.String("venv");
const restartFlag = Flag.Boolean("restart");
const buildCommand = Command.make("build", { venv: venvFlag }, ({ venv }) =>
  build(venv)
);
const compareCommand = Command.make(
  "compare",
  {
    golden: Flag.String("golden"),
    maxProbDiff: Flag.Finite("max-prob-diff").pipe(Flag.withDefault(0.01)),
    requireNeural: Flag.Boolean("require-neural"),
    venv: venvFlag,
  },
  ({ venv, golden, maxProbDiff, requireNeural }) =>
    compare(venv, golden, maxProbDiff, requireNeural)
);
const promoteCommand = Command.make(
  "promote",
  {
    backupName: Flag.String("backup-name").pipe(Flag.optional),
    restart: restartFlag,
    venv: venvFlag,
  },
  ({ venv, backupName, restart }) =>
    promote(venv, Option.getOrUndefined(backupName), restart)
);
const rollbackCommand = Command.make(
  "rollback",
  { restart: restartFlag, venv: venvFlag },
  ({ venv, restart }) => rollback(venv, restart)
);

export const upgradeVenvCli = Command.make("upgrade-venv").pipe(
  Command.withSubcommands([
    buildCommand,
    compareCommand,
    promoteCommand,
    rollbackCommand,
  ]),
  Command.run({ version: "0.1.0" })
);
