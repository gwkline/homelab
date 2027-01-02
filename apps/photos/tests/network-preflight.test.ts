import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import Path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it as test } from "@effect/vitest";
import { Effect } from "effect";
import { parseAllDocuments, stringify } from "yaml";

import { checkNetwork, extractServerPolicy } from "../src/network-preflight.ts";
import { scratch } from "./fixtures.ts";

const manifest = fileURLToPath(
  new URL("../../../deploy/photos/base/networkpolicy.yaml", import.meta.url)
);
const script = fileURLToPath(
  new URL("../src/network-preflight.ts", import.meta.url)
);

interface Rule {
  from?: { namespaceSelector?: object; podSelector?: object }[];
  ports?: { port: number; protocol?: string }[];
}

interface Spec {
  egress?: object[];
  ingress?: Rule[];
  podSelector: { matchLabels: Record<string, string> };
  policyTypes: string[];
}

interface Policy {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string };
  spec: Spec;
}

// Synthetic live objects, so the fixtures cannot drift from the manifest.
const policies = (): Policy[] =>
  parseAllDocuments(readFileSync(manifest, "utf-8")).map(
    (document) => document.toJS() as Policy
  );

const deployment = (name: string, desired = 1, ready = desired) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, namespace: "photos" },
  spec: { replicas: desired },
  status: ready === 0 ? {} : { readyReplicas: ready },
});

const healthy = () => [
  deployment("immich-server"),
  deployment("immich-db"),
  deployment("immich-cache"),
];

const cli = (status: number, ...args: string[]) => {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf-8",
  });
  assert.equal(result.status, status, result.stderr + result.stdout);
  return JSON.parse(result.stdout);
};

const liveSnapshot = (items: unknown[]) => {
  const live = Path.join(scratch(), "live.json");
  writeFileSync(
    live,
    JSON.stringify({ apiVersion: "v1", items, kind: "List" })
  );
  return live;
};

const run = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  effect.pipe(Effect.provide(NodeServices.layer));

const check = Effect.fnUntraced(function* check(
  passed: boolean,
  items: unknown[]
) {
  const result = yield* run(checkNetwork(manifest, liveSnapshot(items)));
  assert.equal(result.passed, passed);
  return result.report;
});

const named = (items: Policy[], name: string) => {
  const found = items.find((item) => item.metadata.name === name);
  assert.ok(found);
  return found;
};

test.live("passes matching policies with every workload Ready", () =>
  Effect.gen(function* checkMatching() {
    const report = yield* check(true, [...policies(), ...healthy()]);
    assert.equal(report.server_to_db, "ok");
    assert.deepEqual(report.other_gaps, {
      incorrect: [],
      missing: [],
      unexpected: [],
    });
    assert.equal(report.connectivity, "not_checked");
  })
);

test.live("reports a missing server-to-db while the backends are Ready", () =>
  Effect.gen(function* checkMissing() {
    const live = policies().filter((policy) =>
      ["default-deny", "server-dependencies", "server-to-cache"].includes(
        policy.metadata.name
      )
    );
    const report = yield* check(false, [
      ...live,
      deployment("immich-server", 1, 0),
      deployment("immich-db"),
      deployment("immich-cache"),
    ]);
    assert.equal(report.server_to_db, "missing");
    assert.deepEqual(report.dependency_policies, {
      "default-deny": "ok",
      "server-dependencies": "ok",
      "server-to-cache": "ok",
      "server-to-db": "missing",
    });
    assert.deepEqual(report.workloads["immich-server"], {
      desired: 1,
      ready: 0,
    });
    assert.deepEqual(report.other_gaps.missing, [
      "server-to-machine-learning",
      "machine-learning-models",
      "photos-backup-egress",
      "photos-restore-drill-egress",
      "backup-to-db",
    ]);
  })
);

const rule = (spec: Spec): Rule => {
  const [first] = spec.ingress ?? [];
  assert.ok(first);
  return first;
};

const incorrectCases: [string, (spec: Spec) => void][] = [
  [
    "another port",
    (spec) => {
      rule(spec).ports = [{ port: 6379, protocol: "TCP" }];
    },
  ],
  [
    "another protocol",
    (spec) => {
      rule(spec).ports = [{ port: 5432, protocol: "UDP" }];
    },
  ],
  [
    "every port",
    (spec) => {
      delete rule(spec).ports;
    },
  ],
  [
    "every client",
    (spec) => {
      delete rule(spec).from;
    },
  ],
  [
    "every namespace",
    (spec) => {
      rule(spec).from = [
        {
          namespaceSelector: {},
          podSelector: { matchLabels: { app: "immich-server" } },
        },
      ];
    },
  ],
  [
    "an extra client",
    (spec) => {
      rule(spec).from?.push({ podSelector: { matchLabels: { app: "other" } } });
    },
  ],
  [
    "another target",
    (spec) => {
      spec.podSelector.matchLabels.app = "immich-cache";
    },
  ],
  [
    "no rule",
    (spec) => {
      delete spec.ingress;
    },
  ],
];
for (const [label, changeSpec] of incorrectCases) {
  test.live(`calls server-to-db with ${label} incorrect`, () =>
    Effect.gen(function* checkIncorrect() {
      const live = policies();
      changeSpec(named(live, "server-to-db").spec);
      const report = yield* check(false, [...live, ...healthy()]);
      assert.equal(report.server_to_db, "incorrect");
    })
  );
}

test.live("ignores ordering, defaulted protocol and dropped empty rules", () =>
  Effect.gen(function* checkCanonical() {
    const live = policies();
    const [port] = rule(named(live, "server-to-db").spec).ports ?? [];
    delete port?.protocol;
    named(live, "server-dependencies").spec.egress?.reverse();
    named(live, "default-deny").spec.ingress = [];
    yield* check(true, [...live, ...healthy()]);
  })
);

test.live("does not treat an empty rule as default deny", () =>
  Effect.gen(function* checkEmptyRule() {
    const live = policies();
    named(live, "default-deny").spec.ingress = [{}];
    const report = yield* check(false, [...live, ...healthy()]);
    assert.equal(report.dependency_policies["default-deny"], "incorrect");
  })
);

test.live(
  "lists unrelated drift as gaps without failing the dependency path",
  () =>
    Effect.gen(function* checkDrift() {
      const live = policies();
      named(live, "backup-to-db").spec.ingress = [{}];
      live.push({
        ...named(policies(), "server-to-cache"),
        metadata: { name: "allow-all", namespace: "photos" },
      });
      const report = yield* check(true, [...live, ...healthy()]);
      assert.deepEqual(report.other_gaps, {
        incorrect: ["backup-to-db"],
        missing: [],
        unexpected: ["allow-all"],
      });
    })
);

const unreadyServers = [
  ["held at zero", deployment("immich-server", 0)],
  ["partly ready", deployment("immich-server", 2, 1)],
  ["absent", null],
] as const;
for (const [label, server] of unreadyServers) {
  test.live(`fails a server that is ${label}`, () =>
    Effect.gen(function* checkUnready() {
      const report = yield* check(false, [
        ...policies(),
        ...(server === null ? [] : [server]),
        deployment("immich-db"),
        deployment("immich-cache"),
      ]);
      assert.equal(report.server_to_db, "ok");
    })
  );
}

test("extracts only server-to-db and keeps the rendered labels", () => {
  const rendered = Path.join(scratch(), "photos.yaml");
  const labelled = policies().map((policy) => ({
    ...policy,
    metadata: {
      ...policy.metadata,
      labels: { "app.kubernetes.io/part-of": "homelab" },
    },
  }));
  writeFileSync(
    rendered,
    [{ apiVersion: "v1", kind: "Namespace" }, ...labelled]
      .map((document) => stringify(document))
      .join("---\n")
  );
  assert.deepEqual(
    cli(0, "server-to-db", rendered),
    named(labelled, "server-to-db")
  );
});

test.live("rejects unusable input rather than reporting it missing", () =>
  Effect.gen(function* checkUnusable() {
    const dir = scratch();
    const bad = Path.join(dir, "bad");
    for (const text of ["", "{", '{"kind": "Status"}']) {
      writeFileSync(bad, text);
      yield* Effect.flip(run(checkNetwork(manifest, bad)));
      yield* Effect.flip(run(extractServerPolicy(bad)));
    }
    const absent = Path.join(dir, "absent");
    yield* Effect.flip(run(checkNetwork(manifest, absent)));
    const elsewhere = named(policies(), "server-to-db");
    elsewhere.metadata.namespace = "default";
    yield* Effect.flip(run(checkNetwork(manifest, liveSnapshot([elsewhere]))));
  })
);

test("the CLI emits JSON and exit codes for a match, drift and unusable input", () => {
  const live = liveSnapshot([...policies(), ...healthy()]);
  assert.equal(cli(0, "check", manifest, live).server_to_db, "ok");
  const drift = liveSnapshot([
    ...policies().filter((policy) => policy.metadata.name !== "server-to-db"),
    ...healthy(),
  ]);
  assert.equal(cli(1, "check", manifest, drift).server_to_db, "missing");
  const absent = Path.join(scratch(), "absent");
  const invalid = { status: "invalid_input" };
  assert.deepEqual(cli(2, "check", manifest, absent), invalid);
  assert.deepEqual(cli(2, "server-to-db", absent), invalid);
});
