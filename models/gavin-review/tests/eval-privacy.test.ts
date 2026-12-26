import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vitest";

const modelDir = path.resolve(import.meta.dirname, "..");

test("eval.py is strictly offline by default and requires --allow-remote-judge opt-in", () => {
  const testFile = path.join(import.meta.dirname, "test_eval_privacy.py");
  const output = execFileSync("python3", ["-m", "unittest", "-v", testFile], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(output).toBeDefined();
});

test("Makefile default eval targets omit --allow-remote-judge unless ALLOW_REMOTE_JUDGE=1", () => {
  const makefile = path.join(modelDir, "Makefile");

  const defaultBaseline = execFileSync(
    "make",
    ["-n", "-f", makefile, "eval-baseline"],
    {
      encoding: "utf-8",
      env: {
        ...process.env,
        OPENCODE_GO_API_KEY: "synthetic-key-present-in-env",
      },
    }
  );
  expect(defaultBaseline).not.toContain("--allow-remote-judge");

  const defaultEval = execFileSync("make", ["-n", "-f", makefile, "eval"], {
    encoding: "utf-8",
    env: {
      ...process.env,
      OPENCODE_GO_API_KEY: "synthetic-key-present-in-env",
    },
  });
  expect(defaultEval).not.toContain("--allow-remote-judge");

  const optInEval = execFileSync(
    "make",
    ["-n", "-f", makefile, "eval", "ALLOW_REMOTE_JUDGE=1"],
    { encoding: "utf-8" }
  );
  expect(optInEval).toContain("--allow-remote-judge");
});
