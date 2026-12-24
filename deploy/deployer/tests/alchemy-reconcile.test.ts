// @effect-diagnostics asyncFunction:off
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  ImageDigests,
  pinDeployerImages,
  reconcileManifests,
  resolveDeployerKubeconfig,
} from "@homelab/apps-iac/deployer";
import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Effect, Schema } from "effect";
import * as FileSystem from "effect/FileSystem";

import { deployerObjects } from "../src/shared.ts";

const repo = "ghcr.io/gwkline/homelab/console";
const image = `${repo}@sha256:${"a".repeat(64)}`;
const revision = "b".repeat(40);
const deployPath = "/apis/apps/v1/namespaces/agents/deployments/console";
const fixture: KubeObject = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "console", namespace: "agents" },
  spec: {
    replicas: 1,
    template: {
      spec: { containers: [{ image: `${repo}:latest`, name: "app" }] },
    },
  },
};

const FakeManifest = Schema.Struct({
  apiVersion: Schema.String,
  kind: Schema.String,
  metadata: Schema.Struct({
    annotations: Schema.Record(Schema.String, Schema.String),
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    replicas: Schema.Int,
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(
          Schema.Struct({ image: Schema.String, name: Schema.String })
        ),
      }),
    }),
  }),
});

test("Alchemy reconciles a pinned deployment previously owned by deployer", async (t) => {
  const work = mkdtempSync(path.join(tmpdir(), "deployer-alchemy-"));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const certFile = path.join(work, "cert.pem");
  const keyFile = path.join(work, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-noenc",
      "-keyout",
      keyFile,
      "-out",
      certFile,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" }
  );
  const cert = readFileSync(certFile);
  const tokenFile = path.join(work, "token");
  const token = "fixture-only";
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const workUid = "existing-deployment";
  let live = {
    ...fixture,
    metadata: {
      ...fixture.metadata,
      managedFields: [{ manager: "deployer" }],
      uid: workUid,
    },
    spec: fixture["spec"],
  };
  const patches: {
    contentType: string | undefined;
    manifest: unknown;
    url: string;
  }[] = [];
  let rejectRetirement = false;
  const server = createServer(
    { cert, key: readFileSync(keyFile) },
    (request, response) => {
      const url = new URL(request.url ?? "/", "https://127.0.0.1");
      response.setHeader("Content-Type", "application/json");
      if (request.headers.authorization !== `Bearer ${token}`) {
        response
          .writeHead(400)
          .end(JSON.stringify({ message: "Expected fixture bearer token" }));
        return;
      }
      if (url.pathname !== deployPath) {
        response.writeHead(404).end(JSON.stringify({ message: "Not found" }));
        return;
      }
      if (request.method === "GET") {
        response.end(JSON.stringify(live));
        return;
      }
      if (request.method !== "PATCH") {
        response
          .writeHead(405)
          .end(JSON.stringify({ message: "Expected PATCH" }));
        return;
      }
      let body = "";
      request.setEncoding("utf-8");
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        const contentType = request.headers["content-type"];
        const manager = url.searchParams.get("fieldManager");
        const force = url.searchParams.get("force");
        const patch: unknown = JSON.parse(body);
        patches.push({
          contentType,
          manifest: patch,
          url: `${url.pathname}${url.search}`,
        });
        if (
          live.metadata.managedFields.some(
            (entry) => entry.manager !== manager
          ) &&
          force !== "true"
        ) {
          response
            .writeHead(409)
            .end(JSON.stringify({ message: "Field owned by deployer" }));
          return;
        }
        if (contentType !== "application/apply-patch+yaml") {
          response
            .writeHead(400)
            .end(
              JSON.stringify({ message: "Expected Alchemy server-side apply" })
            );
          return;
        }
        switch (manager) {
          case "alchemy": {
            const manifest = Schema.decodeUnknownSync(FakeManifest)(patch);
            live = {
              ...manifest,
              metadata: {
                ...manifest.metadata,
                managedFields: [
                  ...live.metadata.managedFields.filter(
                    (field) => field.manager !== "alchemy"
                  ),
                  { manager },
                ],
                uid: live.metadata.uid,
              },
            };
            break;
          }
          case "deployer": {
            if (rejectRetirement) {
              response
                .writeHead(403)
                .end(JSON.stringify({ message: "Forbidden" }));
              return;
            }
            live.metadata.managedFields = live.metadata.managedFields.filter(
              (field) => field.manager !== "deployer"
            );
            break;
          }
          default: {
            response
              .writeHead(400)
              .end(JSON.stringify({ message: "Unexpected manager" }));
            return;
          }
        }
        response.end(JSON.stringify(live));
      });
    }
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const kubeconfig = path.join(work, "kubeconfig");
  const stateDir = path.join(work, "reconcile-state");
  const ambientDir = path.join(work, "ambient-state");
  writeFileSync(
    kubeconfig,
    JSON.stringify({
      apiVersion: "v1",
      clusters: [
        {
          cluster: {
            "certificate-authority": certFile,
            server: `https://127.0.0.1:${address.port}`,
          },
          name: "fixture",
        },
      ],
      contexts: [
        { context: { cluster: "fixture", user: "fixture" }, name: "fixture" },
      ],
      "current-context": "fixture",
      kind: "Config",
      users: [{ name: "fixture", user: { tokenFile } }],
    })
  );
  assert.equal(live.metadata.managedFields[0]?.manager, "deployer");
  const manifests = await Effect.runPromise(
    Effect.gen(function* desired() {
      const pins = yield* Schema.decodeEffect(ImageDigests)({
        [repo]: image,
      });
      return yield* deployerObjects(
        revision,
        yield* pinDeployerImages([fixture], pins)
      );
    })
  );
  const prior = process.env["ALCHEMY_DIR"];
  process.env["ALCHEMY_DIR"] = ambientDir;
  t.after(() => {
    if (prior === undefined) {
      delete process.env["ALCHEMY_DIR"];
    } else {
      process.env["ALCHEMY_DIR"] = prior;
    }
  });
  await Effect.runPromise(
    reconcileManifests({ kubeconfig, manifests, stage: "regular", stateDir })
  );
  assert.deepEqual(patches, [
    {
      contentType: "application/apply-patch+yaml",
      manifest: manifests[0],
      url: `${deployPath}?fieldManager=alchemy&force=true`,
    },
    {
      contentType: "application/apply-patch+yaml",
      manifest: {
        apiVersion: fixture.apiVersion,
        kind: fixture.kind,
        metadata: fixture.metadata,
      },
      url: `${deployPath}?fieldManager=deployer&force=true`,
    },
  ]);
  const applied = Schema.decodeUnknownSync(FakeManifest)(patches[0]?.manifest);
  assert.equal(applied.spec.template.spec.containers[0]?.image, image);
  assert.equal(
    applied.metadata.annotations["deployer.homelab/revision"],
    revision
  );
  assert.deepEqual(
    JSON.parse(applied.metadata.annotations["deployer.homelab/intent"] ?? ""),
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "console", namespace: "agents" },
      spec: { replicas: 1 },
    }
  );
  assert.equal(live.metadata.uid, workUid);
  assert.deepEqual(live.metadata.managedFields, [{ manager: "alchemy" }]);
  assert.deepEqual(live.spec, applied.spec);
  assert.equal(existsSync(ambientDir), false);
  assert.equal(process.env["ALCHEMY_DIR"], ambientDir);
  const state = path.join(stateDir, "state", "homelab-deployer", "regular");
  const row = readdirSync(state).find((file) => !file.startsWith("__"));
  assert.ok(row);
  const contents = readFileSync(path.join(state, row), "utf-8");
  assert.ok(contents.includes(workUid));
  assert.ok(contents.includes(image));
  assert.ok(!contents.includes(token));
  await Effect.runPromise(
    reconcileManifests({
      kubeconfig,
      manifests: [],
      stage: "regular",
      stateDir,
    })
  );
  assert.equal(patches.length, 2);
  assert.equal(live.metadata.uid, workUid);
  await Effect.runPromise(
    reconcileManifests({ kubeconfig, manifests, onlyLegacy: true, stateDir })
  );
  assert.equal(patches.length, 2);
  await Effect.runPromise(
    reconcileManifests({
      kubeconfig,
      manifests,
      stage: "already-owned",
      stateDir,
    })
  );
  assert.deepEqual(
    patches.slice(2).map(({ url }) => url),
    [`${deployPath}?fieldManager=alchemy&force=true`]
  );

  live.metadata.managedFields.push({ manager: "deployer" });
  rejectRetirement = true;
  const retry = reconcileManifests({
    kubeconfig,
    manifests,
    onlyLegacy: true,
    stage: "retry",
    stateDir,
  });
  await assert.rejects(
    Effect.runPromise(retry),
    /Cannot retire deployer ownership.*HTTP 403/u
  );
  rejectRetirement = false;
  await Effect.runPromise(retry);
  assert.deepEqual(live.metadata.managedFields, [{ manager: "alchemy" }]);
  assert.deepEqual(live.spec, applied.spec);
});

test("in-cluster kubeconfig references mounted credentials without reading them", async (t) => {
  const prior = process.env;
  t.after(() => {
    process.env = prior;
  });
  process.env = {
    KUBERNETES_SERVICE_HOST: "fd00::1",
    KUBERNETES_SERVICE_PORT: "443",
  };
  const files = new Map<string, string>();
  const filesystem = FileSystem.makeNoop({
    exists: (file) =>
      Effect.succeed(
        file === "/var/run/secrets/kubernetes.io/serviceaccount/token"
      ),
    writeFileString: (file, content) =>
      Effect.sync(() => {
        files.set(file, content);
      }),
  });
  const resolve = resolveDeployerKubeconfig("/work").pipe(
    Effect.provideService(FileSystem.FileSystem, filesystem)
  );
  assert.equal(await Effect.runPromise(resolve), "/work/kubeconfig.json");
  const config = JSON.parse(files.get("/work/kubeconfig.json") ?? "");
  assert.deepEqual(config.clusters[0].cluster, {
    "certificate-authority":
      "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
    server: "https://[fd00::1]:443",
  });
  assert.deepEqual(config.users[0].user, {
    tokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token",
  });
  process.env["KUBECONFIG"] = "/from-env:/ignored";
  assert.equal(await Effect.runPromise(resolve), "/from-env");
  delete process.env["KUBECONFIG"];
  delete process.env["KUBERNETES_SERVICE_HOST"];
  await assert.rejects(Effect.runPromise(resolve), /Set KUBECONFIG/u);
});
