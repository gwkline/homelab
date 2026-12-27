import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const evalScript = fileURLToPath(new URL("../evals/eval.py", import.meta.url));

const harness = `
import json, os, runpy, shutil, sys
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
    if "--commit" in sys.argv:
        original = Path(sys.argv[0])
        eval_dir = Path(directory) / "harness/evals"
        (eval_dir / "results").mkdir(parents=True)
        shutil.copyfile(original, eval_dir / original.name)
        shutil.copyfile(original.parent / "results/baseline-v1clean.json",
                        eval_dir / "results/baseline-v1clean.json")
        sys.argv[0] = str(eval_dir / original.name)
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
    tag = sys.argv[sys.argv.index("--tag") + 1] if "--tag" in sys.argv else "v1"
    out = Path(directory) / f"evals/results-{tag}"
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
    if "--commit" in sys.argv:
        committed = json.loads((eval_dir / f"results/baseline-{tag}.json").read_text())
        assert committed["tag"] == tag
        assert committed["judge"] == results["judge"]
        assert committed["perplexity"] == results["perplexity"]
        assert set(committed) == {"tag", "timestamp", "base_baseline", "judge",
                                  "perplexity", "length_format", "prompts_evaluated"}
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

it("writes a versioned aggregate-only baseline for the sweep", () => {
  const result = evaluate("--skip-base", "--commit", "--tag", "candidate");
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("results/baseline-candidate.json");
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
