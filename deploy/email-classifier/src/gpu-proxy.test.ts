import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const server = fileURLToPath(new URL("../base/api/main.py", import.meta.url));
const suffix = ".ts.net";
const peer = {
  GPU_CLASSIFIER_ADDRESS: "100.100.100.100",
  GPU_CLASSIFIER_HOSTNAME: `example.tailnet${suffix}`,
};
const version = "test-version";
const good = {
  device: "cuda:0",
  label: "archive",
  model_version: version,
  probabilities: { archive: 0.96, "mark-read": 0.02, respond: 0.02 },
};

const harness = `
import contextlib, http.client, importlib.util, json, os, sys, types
from unittest.mock import Mock, patch

try:
    from fastapi.testclient import TestClient
    import httpx, joblib
except ImportError as exc:
    sys.exit(f"{exc}; install deploy/email-classifier/requirements-test.txt in a Python venv and activate it")

# No embedding model is loaded when invoking the app without its lifespan.
embedder = types.ModuleType("sentence_transformers")
embedder.SentenceTransformer = Mock(side_effect=AssertionError("test attempted to load embeddings"))
sys.modules["sentence_transformers"] = embedder
spec = importlib.util.spec_from_file_location("classifier_api", sys.argv[1])
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)
case = json.loads(sys.argv[2])
with contextlib.redirect_stdout(sys.stderr):
    result = probe(api, case)
print(json.dumps(result))
`;

const probe = (body: string, input: object = {}): unknown => {
  const result = spawnSync(
    "python3",
    ["-B", "-c", `${body}\n${harness}`, server, JSON.stringify(input)],
    { encoding: "utf-8", timeout: 5000 }
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `Python GPU proxy probe failed: ${result.error ?? result.stderr}`
    );
  }
  return JSON.parse(result.stdout);
};

const predict = (overrides: Record<string, unknown> = {}) =>
  probe(
    `
def probe(api, case):
    api.STATE.update(clf=object(), neural={"version": case["version"]})
    body = json.dumps(case["body"]).encode()
    if case.get("nan"):
        body = body.replace(b'"not-a-number"', b'NaN')
    response = Mock(status=case["status"])
    response.read.side_effect = lambda size: body[:size]
    connection = Mock()
    connection.getresponse.return_value = response
    open_connection = Mock(return_value=connection)
    if case.get("timeout"):
        open_connection.side_effect = TimeoutError
    cpu = Mock(return_value=("respond", {"respond": 1.0}))
    with patch.dict(os.environ, case["env"], clear=True), \\
         patch.object(api, "DirectHTTPSConnection", open_connection), \\
         patch.object(api, "neural_predict", cpu):
        result = TestClient(api.app).post("/predict", json={
            "from": "fake@example.com", "subject": "synthetic", "snippet": "hello",
        })
    requests = [
        [*call.args, json.loads(call.kwargs["body"]), call.kwargs["headers"]]
        for call in connection.request.call_args_list
    ]
    return {
        "status": result.status_code, "body": result.json(), "cpuCalls": cpu.call_count,
        "connections": [[*call.args, call.kwargs] for call in open_connection.call_args_list],
        "requests": requests, "closed": connection.close.call_count,
    }
    `,
    { body: good, env: peer, status: 200, version, ...overrides }
  );

const cpu = {
  body: { inference_device: "cpu", label: "respond" },
  cpuCalls: 1,
  status: 200,
};

describe("FastAPI GPU proxy", () => {
  it("keeps health independent of classifier readiness", () => {
    expect(
      probe(
        `
def probe(api, case):
    client = TestClient(api.app)
    with patch.dict(os.environ, {}, clear=True):
        not_ready = client.get("/readyz")
        health = client.get("/healthz")
        api.STATE.update(clf=object(), version=case["version"])
        ready = client.get("/readyz")
    return [[r.status_code, r.json()] for r in (not_ready, health, ready)]
    `,
        { version }
      )
    ).toEqual([
      [503, { ok: false }],
      [200, { ok: true }],
      [200, { inference_device: "cpu", model_version: version, ok: true }],
    ]);
  });

  it("uses CPU without a configured peer", () => {
    expect(predict({ env: {} })).toMatchObject({ ...cpu, connections: [] });
  });

  it("sends synthetic mail to the peer and bypasses CPU on a valid reply", () => {
    expect(predict()).toMatchObject({
      body: {
        inference_device: "cuda:0",
        label: "archive",
        model_version: version,
        probabilities: good.probabilities,
      },
      closed: 1,
      connections: [
        [
          peer.GPU_CLASSIFIER_HOSTNAME,
          peer.GPU_CLASSIFIER_ADDRESS,
          8443,
          { timeout: 3 },
        ],
      ],
      cpuCalls: 0,
      requests: [
        [
          "POST",
          "/predict",
          { from: "fake@example.com", snippet: "hello", subject: "synthetic" },
          { "Content-Type": "application/json" },
        ],
      ],
      status: 200,
    });
  });

  it.each([
    ["wrong version", { body: { ...good, model_version: "other" } }],
    ["wrong device", { body: { ...good, device: "cpu" } }],
    ["unknown label", { body: { ...good, label: "bogus" } }],
    [
      "NaN probability",
      {
        body: {
          ...good,
          probabilities: {
            archive: 0.5,
            "mark-read": 0.5,
            respond: "not-a-number",
          },
        },
        nan: true,
      },
    ],
    [
      "probabilities that do not sum to one",
      {
        body: {
          ...good,
          probabilities: { archive: 0.2, "mark-read": 0.3, respond: 0.1 },
        },
      },
    ],
    ["HTTP 503", { status: 503 }],
  ])(
    "falls back to CPU and closes the connection on %s",
    (_name, overrides) => {
      expect(predict(overrides)).toMatchObject({ ...cpu, closed: 1 });
    }
  );

  it.each([
    ["address", { ...peer, GPU_CLASSIFIER_ADDRESS: "192.168.1.1" }],
    ["hostname", { ...peer, GPU_CLASSIFIER_HOSTNAME: "example.com" }],
  ])("never connects with an invalid %s", (_name, env) => {
    expect(predict({ env })).toMatchObject({ ...cpu, connections: [] });
  });

  it("connects to the pinned IP and verifies TLS for the configured hostname", () => {
    expect(
      probe(
        `
def probe(api, case):
    raw, wrapped, context = Mock(), Mock(), Mock()
    context.wrap_socket.return_value = wrapped
    with patch.object(api.ssl, "create_default_context", return_value=context), \\
         patch.object(api.socket, "create_connection", return_value=raw) as connect:
        connection = api.DirectHTTPSConnection(case["host"], case["address"], 8443, 3.0)
        connection.connect()
    return {
        "connect": [list(call.args) for call in connect.call_args_list],
        "tls": [
            [call.args[0] is raw, call.kwargs]
            for call in context.wrap_socket.call_args_list
        ],
        "wrapped": connection.sock is wrapped,
    }
    `,
        {
          address: peer.GPU_CLASSIFIER_ADDRESS,
          host: peer.GPU_CLASSIFIER_HOSTNAME,
        }
      )
    ).toEqual({
      connect: [[[peer.GPU_CLASSIFIER_ADDRESS, 8443], 3]],
      tls: [[true, { server_hostname: peer.GPU_CLASSIFIER_HOSTNAME }]],
      wrapped: true,
    });
  });

  it("falls back to CPU on timeout", () => {
    expect(predict({ timeout: true })).toMatchObject({ ...cpu, requests: [] });
  });
});
