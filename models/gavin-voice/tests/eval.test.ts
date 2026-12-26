import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const evalScript = fileURLToPath(new URL("../evals/eval.py", import.meta.url));

const harness = `
import json, os, runpy, sys
from pathlib import Path
from tempfile import TemporaryDirectory

def load_model(path, adapter=None):
    loads.append("base" if adapter is None else "ft")
    return loads[-1], None

def run_judge(gens, exemplars):
    return {name: {"text": 4} for name, samples in gens.items() if samples}, {}

with TemporaryDirectory() as directory:
    os.environ["GAVIN_VOICE_LOCAL"] = directory
    sys.argv = sys.argv[1:]
    main = runpy.run_path(sys.argv[0])["main"]
    loads = []
    main.__globals__.update(
        load_holdout=lambda name: [{"channel": "text", "prompt": "Test", "real": "Example"}],
        load_model=load_model,
        run_gen_pass=lambda model, tok, entries: [
            {"channel": "text", "prompt": "Test", "gen": model}
        ],
        run_ppl_pass=lambda model, tok, entries: {"text": 2},
        run_judge=run_judge,
    )
    main()
    out = Path(directory) / "evals/results-v1"
    results = json.loads((out / "results.json").read_text())
    baseline = json.loads(main.__globals__["BASELINE"].read_text())
    generations = json.loads((out / "generations.json").read_text())
    if "--skip-base" in sys.argv:
        assert loads == ["ft"]
        assert results["judge"]["base"] == baseline["judge"]["base"]
        assert results["perplexity"]["base"] == baseline["perplexity"]["base"]
        for channel in results["length_format"]:
            assert results["length_format"][channel]["base"] == baseline["length_format"][channel]["base"]
        assert generations["base"] == []
        assert "historical aggregates" in (out / "report.md").read_text()
    else:
        assert loads == ["ft", "base"]
        assert results["judge"]["base"] == {"text": 4}
        assert results["perplexity"]["base"] == {"text": 2}
        assert generations["base"][0]["gen"] == "base"
`;

const evaluate = (...args: string[]) =>
  spawnSync("python3", ["-B", "-c", harness, evalScript, ...args], {
    encoding: "utf-8",
    timeout: 5000,
  });

it.each(["full", "skip-base"])("writes eval scores in %s mode", (mode) => {
  const result = mode === "skip-base" ? evaluate("--skip-base") : evaluate();
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
});

it.each([
  ["--holdout", "secondary-v4"],
  ["--base-model", "/different-model"],
])("rejects --skip-base with %s %s", (flag, value) => {
  const result = evaluate("--skip-base", flag, value);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(2);
  expect(result.stderr).toContain(
    "requires the default model and primary holdout"
  );
});
