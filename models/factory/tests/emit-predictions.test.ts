import { execFileSync } from "node:child_process";
import path from "node:path";

import { test } from "vitest";

test("emit_predictions joins synthetic eval JSON without writing message text", () => {
  const testFile = path.resolve(
    import.meta.dirname,
    "../../email-classifier/src/test_emit_predictions.py"
  );
  execFileSync("python3", ["-m", "unittest", "-v", testFile], {
    encoding: "utf-8",
    cwd: path.resolve(import.meta.dirname, "../../email-classifier/src"),
    stdio: ["ignore", "pipe", "pipe"],
  });
});
