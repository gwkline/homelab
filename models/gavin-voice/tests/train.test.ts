import { spawnSync } from "node:child_process";
import {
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
