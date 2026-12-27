import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const project = fileURLToPath(new URL("..", import.meta.url));

it("make train writes fresh checkpoints and refuses an existing output path", (t) => {
  const local = mkdtempSync(path.join(tmpdir(), "gavin-voice-train-"));
  t.onTestFinished(() => rmSync(local, { force: true, recursive: true }));
  const checkpoints = path.join(local, "checkpoints");
  const previous = path.join(checkpoints, "adapter_v1");
  const weights = "adapters.safetensors";
  mkdirSync(previous, { recursive: true });
  writeFileSync(path.join(previous, weights), "existing");
  mkdirSync(path.join(local, "venv/bin"), { recursive: true });
  writeFileSync(
    path.join(local, "venv/bin/mlx_lm.lora"),
    '#!/bin/bash\ntest -f "$2" && printf fresh > "$5/adapters.safetensors"\n',
    { mode: 0o700 }
  );

  const run = (adapter: string) =>
    spawnSync(
      "make",
      [
        "-C",
        project,
        "train",
        `GAVIN_VOICE_LOCAL=${local}`,
        `ADAPTER=${adapter}`,
        "POST_TRAIN_EVAL=0",
      ],
      {
        encoding: "utf-8",
        timeout: 5000,
      }
    );
  for (const adapter of ["", "", path.join(checkpoints, "candidate")]) {
    const result = run(adapter);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }
  const fresh = readdirSync(checkpoints).filter((entry) =>
    entry.startsWith("adapter_run.")
  );
  expect(fresh).toHaveLength(2);
  for (const entry of [...fresh, "candidate"]) {
    expect(readFileSync(path.join(checkpoints, entry, weights), "utf-8")).toBe(
      "fresh"
    );
  }
  expect(run(previous).status).not.toBe(0);
  expect(readFileSync(path.join(previous, weights), "utf-8")).toBe("existing");
});

it("make train sweeps the successful adapter by default and skips failed training", (t) => {
  const local = mkdtempSync(path.join(tmpdir(), "gavin-voice-sweep-"));
  t.onTestFinished(() => rmSync(local, { force: true, recursive: true }));
  const bin = path.join(local, "venv/bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, script] of [
    ["mlx_lm.lora", 'exit "$TRAIN_STATUS"'],
    ["python", 'printf "%s\\n" "$@" > "$GAVIN_VOICE_LOCAL/eval-args"'],
    ["node", 'printf "%s\\n" "$@" > "$GAVIN_VOICE_LOCAL/diff-args"'],
  ] as const) {
    writeFileSync(path.join(bin, name), `#!/bin/bash\n${script}\n`, {
      mode: 0o700,
    });
  }
  const run = (adapter: string, status: string, ...args: string[]) =>
    spawnSync(
      "make",
      [
        "-C",
        project,
        "train",
        `GAVIN_VOICE_LOCAL=${local}`,
        `ADAPTER=${adapter}`,
        "EVAL_ARGS=--holdout holdout",
        ...args,
      ],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          POST_TRAIN_EVAL: "",
          TAG: "",
          TRAIN_STATUS: status,
        },
        timeout: 5000,
      }
    );
  const recorded = (name: string) =>
    readFileSync(path.join(local, name), "utf-8").trimEnd().split("\n");
  const adapter = path.join(local, "adapter_candidate");
  const success = run(adapter, "0");
  expect(success.status, success.stderr).toBe(0);
  expect(recorded("eval-args")).toEqual([
    path.join(project, "evals/eval.py"),
    "--adapter",
    adapter,
    "--tag",
    "candidate",
    "--skip-base",
    "--commit",
    "--holdout",
    "holdout",
  ]);
  expect(recorded("diff-args")).toEqual([
    path.join(project, "scripts/eval-diff.ts"),
    "--tag",
    "candidate",
    "--results-dir",
    path.join(project, "evals/results"),
    "--out",
    path.join(local, "evals/results-candidate/summary.md"),
  ]);

  const failed = run(path.join(local, "adapter_failed"), "7");
  expect(failed.status).not.toBe(0);
  expect(recorded("eval-args")).toContain(adapter);
  expect(recorded("diff-args")).toContain("candidate");

  const tagged = run(path.join(local, "adapter_other"), "0", "TAG=override");
  expect(tagged.status, tagged.stderr).toBe(0);
  expect(recorded("eval-args")).toContain("override");
  expect(recorded("diff-args")).toContain("override");
});

it("refuses to train when an explicit or derived eval tag already has output", (t) => {
  const local = mkdtempSync(path.join(tmpdir(), "gavin-voice-eval-tag-"));
  t.onTestFinished(() => rmSync(local, { force: true, recursive: true }));
  const bin = path.join(local, "venv/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "mlx_lm.lora"), "#!/bin/bash\ntouch trained\n", {
    mode: 0o700,
  });
  const results = path.join(local, "evals/results-existing");
  mkdirSync(results, { recursive: true });
  const adapter = path.join(local, "adapter_existing");
  for (const [tag, output] of [
    ["v1", path.join(project, "evals/results/baseline-v1.json")],
    ["", results],
  ]) {
    const result = spawnSync(
      "make",
      [
        "-C",
        project,
        "train",
        `GAVIN_VOICE_LOCAL=${local}`,
        `ADAPTER=${adapter}`,
        `TAG=${tag}`,
        "POST_TRAIN_EVAL=1",
      ],
      { encoding: "utf-8", timeout: 5000 }
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      `Eval output already exists for TAG=${tag || "existing"}: ${output}`
    );
    expect(existsSync(path.join(local, "trained"))).toBe(false);
    expect(existsSync(adapter)).toBe(false);
  }
});

it("make eval-sweep rejects an omitted adapter instead of using the default", () => {
  const env = { ...process.env };
  delete env.ADAPTER;
  const result = spawnSync("make", ["-C", project, "eval-sweep", "TAG=v99"], {
    encoding: "utf-8",
    env,
    timeout: 5000,
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(
    "eval-sweep requires an explicit ADAPTER=<path>"
  );
});
