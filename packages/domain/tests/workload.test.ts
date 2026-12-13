import { it } from "@effect/vitest";
import { Arbitrary, Effect, Equal, Result, Schema } from "effect";
import { assert } from "vitest";

import { Workload, versionFromImage } from "../src/workload.ts";

const decode = Schema.decodeUnknownResult(Workload);
const encode = Schema.encodeSync(Workload);

// Projections of the controllers this cluster runs, one per kind. The
// health is what the feed computes from the controller; the counter
// absences are the API's own omission, not a missing fixture.
const panel = {
  containers: [
    { image: "ghcr.io/gwkline/homelab/panel:latest", name: "panel" },
  ],
  created: "2026-11-19T18:24:07Z",
  health: "healthy",
  kind: "Deployment",
  name: "panel",
  namespace: "agents",
  replicas: {
    available: 1,
    desired: 1,
    ready: 1,
    updated: 1,
  },
  version: "latest",
} as const;

const knowledgeEmbedder = {
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/knowledge-embedder:latest",
      name: "knowledge-embedder",
    },
  ],
  created: "2026-12-09T00:12:31Z",
  health: "progressing",
  kind: "Deployment",
  name: "knowledge-embedder",
  namespace: "agents",
  replicas: {
    desired: 1,
    unavailable: 1,
    updated: 1,
  },
  version: "latest",
} as const;

const emailClassifier = {
  containers: [
    {
      image:
        "python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b",
      name: "email-classifier",
    },
  ],
  created: "2026-11-27T14:05:09Z",
  health: "degraded",
  kind: "Deployment",
  name: "email-classifier",
  namespace: "email-agent",
  replicas: {
    desired: 1,
    unavailable: 1,
    updated: 1,
  },
  version: "3.12-slim",
} as const;

const hermes = {
  containers: [
    { image: "ghcr.io/gwkline/homelab/hermes:latest", name: "skills-sync" },
    { image: "ghcr.io/gwkline/homelab/hermes:latest", name: "hermes" },
  ],
  created: "2026-11-18T04:12:31Z",
  health: "healthy",
  kind: "StatefulSet",
  name: "hermes",
  namespace: "agents",
  replicas: {
    available: 1,
    desired: 1,
    ready: 1,
    updated: 1,
  },
  version: "latest",
} as const;

const alloy = {
  containers: [{ image: "docker.io/grafana/alloy:v1.9.2", name: "alloy" }],
  created: "2026-10-07T18:18:41Z",
  health: "healthy",
  kind: "DaemonSet",
  name: "alloy",
  namespace: "agents",
  replicas: {
    available: 3,
    desired: 3,
    ready: 3,
    unavailable: 0,
    updated: 3,
  },
  version: "v1.9.2",
} as const;

// A DaemonSet whose controller has not written a status yet: the readings
// are absent and health is the feed's honest unknown.
const unobserved = {
  ...alloy,
  health: "unknown",
  name: "kube-proxy",
  namespace: "kube-system",
  replicas: {},
} as const;

const samples = [panel, knowledgeEmbedder, emailClassifier, hermes, alloy];

it("decodes the cluster's workload projections", () => {
  for (const sample of [...samples, unobserved]) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a count the controller omitted stays absent, never zero", () => {
  const decoded = Result.getOrThrow(decode(knowledgeEmbedder));
  assert.isFalse("available" in decoded.replicas);
  assert.isFalse("ready" in decoded.replicas);
  assert.isFalse("readyReplicas" in decoded);
  assert.equal(decoded.replicas.desired, 1);
});

it("health and kind are closed sets, so an unknown value is an issue", () => {
  for (const health of ["ok", "Healthy", "warning", ""]) {
    assert.isTrue(Result.isFailure(decode({ ...panel, health })), health);
  }
  for (const kind of ["ReplicaSet", "Job", "CronJob", "deployment"]) {
    assert.isTrue(Result.isFailure(decode({ ...panel, kind })), kind);
  }
});

it("an impossible replica reading is an issue, never clamped", () => {
  for (const count of [-1, 1.5]) {
    for (const field of [
      "available",
      "desired",
      "ready",
      "unavailable",
      "updated",
    ]) {
      const decoded = decode({
        ...panel,
        replicas: { ...panel.replicas, [field]: count },
      });
      assert.isTrue(Result.isFailure(decoded), `${field}=${count}`);
    }
  }
});

it("a template with no container, or an empty name or image, is rejected", () => {
  assert.isTrue(Result.isFailure(decode({ ...panel, containers: [] })));
  assert.isTrue(
    Result.isFailure(
      decode({ ...panel, containers: [{ image: "", name: "panel" }] })
    )
  );
  assert.isTrue(
    Result.isFailure(
      decode({ ...panel, containers: [{ image: "busybox:1", name: "" }] })
    )
  );
});

it("a digest-only image has no version, and the version stays null", () => {
  assert.equal(
    versionFromImage(
      "ghcr.io/gwkline/homelab/panel@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b"
    ),
    null
  );
  assert.equal(versionFromImage("ghcr.io/gwkline/homelab/panel"), null);
  assert.equal(versionFromImage("ghcr.io/gwkline/homelab/panel:"), null);
  assert.isTrue(Result.isSuccess(decode({ ...panel, version: null })));
});

it("reads the tag from tagged and digest-pinned references alike", () => {
  assert.equal(versionFromImage("grafana/grafana:13.2.6"), "13.2.6");
  assert.equal(
    versionFromImage("docker.io/grafana/alloy:v1.9.2@sha256:abc"),
    "v1.9.2"
  );
  assert.equal(
    versionFromImage("registry.example.test:5000/team/app:1.2.3"),
    "1.2.3"
  );
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panel, containers: undefined },
    { ...panel, created: undefined },
    { ...panel, health: undefined },
    { ...panel, kind: undefined },
    { ...panel, name: undefined },
    { ...panel, namespace: undefined },
    { ...panel, replicas: undefined },
    { ...panel, version: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("workloads round-trip through decode and encode", () => {
  for (const sample of [...samples, unobserved]) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});

// The samples above pin the shapes in the cluster; these properties cover
// the field combinations no fixture happens to include (a tagless image,
// every counter absent, a single-container StatefulSet). Generated objects
// carry a null prototype, so the properties use Effect's structural
// equality rather than a prototype-sensitive comparison.
const arbitrary = Arbitrary.schema(Workload);

it.effect("a generated workload survives encode then decode", () =>
  Effect.gen(function* () {
    const checked = yield* Arbitrary.checkEffect(
      arbitrary,
      (workload) => {
        const encoded = encode(workload);
        const decoded = decode(encoded);
        return Result.isSuccess(decoded)
          ? Equal.equals(Result.getOrThrow(decoded), workload)
          : false;
      },
      { runs: 200, seed: "dm-17-encode-decode" }
    );
    if (checked._tag !== "Passed") {
      assert.fail(Arbitrary.formatCheckFailure(checked));
    }
  })
);

it.effect("a generated workload survives decode then encode", () =>
  Effect.gen(function* () {
    const checked = yield* Arbitrary.checkEffect(
      arbitrary,
      (workload) => {
        const decoded = decode(workload);
        return Result.isSuccess(decoded)
          ? Equal.equals(encode(Result.getOrThrow(decoded)), encode(workload))
          : false;
      },
      { runs: 200, seed: "dm-17-decode-encode" }
    );
    if (checked._tag !== "Passed") {
      assert.fail(Arbitrary.formatCheckFailure(checked));
    }
  })
);
