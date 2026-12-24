import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const server = fileURLToPath(new URL("../base/api/main.py", import.meta.url));

const harness = `
import importlib.util, json, sys, types
from unittest.mock import Mock, patch

try:
    from fastapi.testclient import TestClient
    import httpx, joblib
except ImportError as exc:
    sys.exit(f"{exc}; install deploy/email-classifier/requirements-test.txt in a Python venv and activate it")

embedder = types.ModuleType("sentence_transformers")
embedder.SentenceTransformer = Mock(side_effect=AssertionError("test attempted to load embeddings"))
sys.modules["sentence_transformers"] = embedder
spec = importlib.util.spec_from_file_location("classifier_api", sys.argv[1])
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)
client = TestClient(api.app)
email = {"from": "fake@example.com"}

not_ready = client.get("/readyz")
health = client.get("/healthz")
not_loaded = client.post("/predict", json=email)
clf = Mock(classes_=["archive", "mark-read", "respond"])
clf.predict_proba.return_value = [[0.9, 0.04, 0.06]]
api.STATE.update(clf=clf, encoder=Mock(), version="classical")
classical_ready = client.get("/readyz")
classical = client.post("/predict", json=email)
api.STATE["neural"] = {"version": "neural"}
neural_ready = client.get("/readyz")
with patch.object(api, "neural_predict", return_value=("respond", {"respond": 1.0})):
    neural = client.post("/predict", json=email)
print(json.dumps([[r.status_code, r.json()] for r in (
    not_ready, health, not_loaded, classical_ready, classical, neural_ready, neural
)]))
`;

it("keeps worker health and readiness separate and serves local classical and neural predictions", () => {
  const result = spawnSync("python3", ["-B", "-c", harness, server], {
    encoding: "utf-8",
    timeout: 5000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `Python worker probe failed: ${result.error ?? result.stderr}`
    );
  }
  expect(JSON.parse(result.stdout)).toEqual([
    [503, { ok: false }],
    [200, { ok: true }],
    [503, { detail: "model not loaded" }],
    [200, { model_version: "classical", neural: false, ok: true }],
    [
      200,
      {
        label: "archive",
        latency_ms: expect.any(Number),
        model_version: "classical",
        probabilities: { archive: 0.9, "mark-read": 0.04, respond: 0.06 },
      },
    ],
    [200, { model_version: "neural", neural: true, ok: true }],
    [
      200,
      {
        inference_device: "cpu",
        label: "respond",
        latency_ms: expect.any(Number),
        model_version: "neural",
        probabilities: { respond: 1 },
      },
    ],
  ]);
});
