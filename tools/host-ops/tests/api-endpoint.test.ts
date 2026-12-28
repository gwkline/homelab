import { execFile as execFileCallback } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { RequestListener } from "node:http";
import { createServer } from "node:https";
import type { ServerOptions } from "node:https";
import { createServer as createTcpServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { NodeFileSystem } from "@effect/platform-node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "@effect/vitest";
import { Effect, Schema } from "effect";
import { stringify } from "yaml";

import { checkEndpointSan, runApiEndpoint } from "../src/api-endpoint.ts";
import { exitCodeForError } from "../src/errors.ts";

const execFile = promisify(execFileCallback);
const main = fileURLToPath(
  new URL("../src/api-endpoint-main.ts", import.meta.url)
);
const loopback = "127.0.0.1";
const peerDns = "peer.example.test";
const uid = "synthetic-cluster-uid";
const fixtureToken = "synthetic-fixture-bearer";
const context = "fixture-homelab";
const identity = "/api/v1/namespaces/kube-system";
const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeSync(Json);
const parseReport = Schema.decodeUnknownSync(Json);

let dir: string;
let ca: Buffer;
let cert: Buffer;
let wrongSan: Buffer;
let key: Buffer;
const servers: Server[] = [];

const generateCertificates = Effect.gen(function* () {
  dir = yield* Effect.promise(() =>
    mkdtemp(path.join(tmpdir(), "api-endpoint-"))
  );
  const openssl = (...args: string[]) =>
    Effect.promise(() => execFile("openssl", args, { cwd: dir }));
  yield* openssl(
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-noenc",
    "-days",
    "1",
    "-subj",
    "/CN=fixture-ca",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem"
  );
  yield* openssl(
    "req",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-noenc",
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    "peer.key",
    "-out",
    "peer.csr"
  );
  for (const [name, san] of [
    ["peer", `IP:${loopback},DNS:${peerDns}`],
    ["wrong", "IP:127.0.0.2"],
  ]) {
    const extFile = path.join(dir, `${name}.ext`);
    yield* Effect.promise(() => writeFile(extFile, `subjectAltName=${san}\n`));
    yield* openssl(
      "x509",
      "-req",
      "-in",
      "peer.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      `${name}.ext`,
      "-out",
      `${name}.pem`
    );
  }
  [ca, cert, wrongSan, key] = yield* Effect.promise(() =>
    Promise.all([
      readFile(path.join(dir, "ca.pem")),
      readFile(path.join(dir, "peer.pem")),
      readFile(path.join(dir, "wrong.pem")),
      readFile(path.join(dir, "peer.key")),
    ])
  );
});

beforeAll(() => Effect.runPromise(generateCertificates));

afterEach(() =>
  Promise.all(
    servers.splice(0).map((server) => {
      if (
        "closeAllConnections" in server &&
        typeof server.closeAllConnections === "function"
      ) {
        server.closeAllConnections();
      }
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    })
  )
);

afterAll(() => rm(dir, { force: true, recursive: true }));

const listen = Effect.fnUntraced(function* (server: Server) {
  yield* Effect.promise(
    () =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, loopback, resolve);
      })
  );
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected a fixture TCP port");
  }
  return `https://${loopback}:${address.port}`;
});

const blocked = () =>
  listen(
    createTcpServer((socket) => {
      socket.destroy();
    })
  );

const reply =
  (clusterIdentity = uid): RequestListener =>
  (req, res) => {
    res.end(
      req.url === identity
        ? JSON.stringify({ metadata: { uid: clusterIdentity } })
        : "ok"
    );
  };

const endpoint = Effect.fnUntraced(function* (
  handler: RequestListener = reply(),
  tls?: ServerOptions
) {
  const calls: string[] = [];
  const authorization: (string | undefined)[] = [];
  const url = yield* listen(
    createServer(tls ?? { cert, key }, (req, res) => {
      calls.push(`${req.method} ${req.url}`);
      authorization.push(req.headers.authorization);
      handler(req, res);
    })
  );
  return { url, calls, authorization };
});

interface FixtureOptions {
  readonly kubeconfigPrefix?: string;
  readonly cluster?: Record<string, unknown>;
  readonly user?: Record<string, unknown>;
  readonly allowlist?: Record<string, unknown>;
  readonly json?: boolean;
  readonly timeout?: number;
  readonly args?: (args: string[]) => string[];
  readonly ambient?: boolean;
}

const smokeCli = (args: readonly string[]) =>
  Effect.promise(() =>
    execFile(process.execPath, [main, ...args], {
      env: { ...process.env, KUBECONFIG: path.join(dir, "ambient-ignored") },
      timeout: 5000,
    })
      .then((result) => ({ ...result, code: 0 }))
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          typeof error.code === "number" &&
          "stdout" in error &&
          typeof error.stdout === "string" &&
          "stderr" in error &&
          typeof error.stderr === "string"
        ) {
          return {
            code: error.code,
            stdout: error.stdout,
            stderr: error.stderr,
          };
        }
        throw error;
      })
  );

const smokeInProcess = (args: readonly string[]) =>
  runApiEndpoint(args).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.match({
      onFailure: (error) => ({
        code: exitCodeForError(error),
        stderr: `${error.message}\n`,
        stdout: "",
      }),
      onSuccess: ({ exitCode, stderr, stdout }) => ({
        code: exitCode,
        stderr: stderr.map((line) => `${line}\n`).join(""),
        stdout: stdout.map((line) => `${line}\n`).join(""),
      }),
    })
  );

const smoke = Effect.fnUntraced(function* (
  urls: readonly string[],
  opts: FixtureOptions = {}
) {
  const kubeconfig = path.join(dir, "explicit 'config.yaml");
  const allowlist = path.join(dir, "allowlist.json");
  const config = stringify({
    apiVersion: "v1",
    kind: "Config",
    clusters: [
      {
        name: "fixture",
        cluster: {
          "certificate-authority-data": ca.toString("base64"),
          server: urls[0],
          ...opts.cluster,
        },
      },
    ],
    contexts: [
      { name: context, context: { cluster: "fixture", user: "operator" } },
    ],
    "current-context": "different-context",
    users: [{ name: "operator", user: opts.user ?? { token: fixtureToken } }],
  });
  const source = (opts.kubeconfigPrefix ?? "") + config;
  yield* Effect.promise(() => writeFile(kubeconfig, source));
  const allowlistSource = encodeJson({
    caSha256: sha256(ca),
    clusterIdentity: uid,
    context,
    endpoints: urls.map((url, index) => ({
      kind: index === 0 ? "lan-vip" : "tailnet-peer",
      url,
    })),
    ...opts.allowlist,
  });
  yield* Effect.promise(() => writeFile(allowlist, allowlistSource));
  const args = [
    ...(opts.json === false ? [] : ["smoke", "--json"]),
    "--kubeconfig",
    kubeconfig,
    "--context",
    context,
    "--allowlist",
    allowlist,
    ...(opts.timeout ? ["--timeout-ms", String(opts.timeout)] : []),
  ];
  const invocation = opts.args?.(args) ?? args;
  const execution = yield* opts.ambient
    ? smokeCli(invocation)
    : smokeInProcess(invocation);
  expect(yield* Effect.promise(() => readFile(kubeconfig, "utf-8"))).toBe(
    source
  );
  for (const output of [execution.stdout, execution.stderr]) {
    expect(output).not.toContain(fixtureToken);
    expect(output).not.toContain(key.toString("base64"));
    expect(output).not.toContain("PRIVATE KEY");
    expect(output).not.toContain("certificate-authority-data");
  }
  return execution;
});

describe("api-endpoint smoke", () => {
  it("matches a DNS SAN when the lookup name has a trailing dot", () => {
    const peer = new X509Certificate(cert).toLegacyObject();
    expect(checkEndpointSan(`${peerDns}.`, peer)).toBeUndefined();
  });

  it.live(
    "checks a loopback SAN and emits a one-invocation command; ignores ambient config",
    Effect.fnUntraced(function* () {
      const peer = yield* endpoint();
      const result = yield* smoke([peer.url], { ambient: true, json: false });
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toContain(`lan-vip ${peer.url}: healthy`);
      expect(result.stdout).toContain(
        "config.yaml' --context 'fixture-homelab'"
      );
      expect(result.stdout).toContain(
        `--server='${peer.url}' get --raw=/readyz`
      );
      expect(result.stdout).toContain("Never automatically replay a mutation");
      expect(peer.calls).toEqual([`GET ${identity}`, "GET /readyz"]);
      expect(peer.authorization).toEqual([
        `Bearer ${fixtureToken}`,
        `Bearer ${fixtureToken}`,
      ]);
    })
  );

  it.live(
    "supports static mutual TLS and a relative CA file",
    Effect.fnUntraced(function* () {
      const peer = yield* endpoint(reply(), {
        ca,
        cert,
        key,
        requestCert: true,
        rejectUnauthorized: true,
      });
      const result = yield* smoke([peer.url], {
        cluster: {
          "certificate-authority-data": undefined,
          "certificate-authority": "ca.pem",
        },
        user: {
          "client-certificate": "peer.pem",
          "client-key-data": key.toString("base64"),
        },
      });
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(parseReport(result.stdout)).toMatchObject({
        status: "ok",
        selected: { url: peer.url },
      });
      expect(peer.calls).toEqual([`GET ${identity}`, "GET /readyz"]);
      expect(peer.authorization).toEqual([undefined, undefined]);
    })
  );

  it.live(
    "selects the second endpoint when the first connection is blocked",
    Effect.fnUntraced(function* () {
      const first = yield* blocked();
      const second = yield* endpoint();
      const result = yield* smoke([first, second.url]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(parseReport(result.stdout)).toMatchObject({
        status: "single-server-degraded",
        endpoints: [
          { status: "unreachable" },
          { status: "healthy", kind: "tailnet-peer" },
        ],
        selected: { url: second.url },
      });
      expect(second.calls).toEqual([`GET ${identity}`, "GET /readyz"]);
    })
  );

  it.live(
    "reports multiple healthy endpoints and selects the first in allowlist order",
    Effect.fnUntraced(function* () {
      const first = yield* endpoint();
      const second = yield* endpoint();
      const result = yield* smoke([first.url, second.url]);
      expect(result.code).toBe(0);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "ok",
        endpoints: [{ status: "healthy" }, { status: "healthy" }],
        selected: { url: first.url },
      });
    })
  );

  it.live(
    "hard-stops before sending HTTP credentials to a mismatched SAN, even with matching CN",
    Effect.fnUntraced(function* () {
      const first = yield* endpoint(reply(), { cert: wrongSan, key });
      const second = yield* endpoint();
      const result = yield* smoke([first.url, second.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "trust-error",
        endpoints: [{ status: "trust-error" }],
      });
      expect(first.calls).toEqual([]);
      expect(second.calls).toEqual([]);
    })
  );

  it.live(
    "hard-stops when an HTTPS endpoint serves plain HTTP",
    Effect.fnUntraced(function* () {
      const plain = createHttpServer(reply());
      plain.on("clientError", (_, socket) => {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      });
      const first = yield* listen(plain);
      const second = yield* endpoint();
      const result = yield* smoke([first, second.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        endpoints: [{ status: "trust-error", url: first }],
        status: "trust-error",
      });
      expect(result.stdout).not.toContain("selected");
      expect(second.calls).toEqual([]);
    })
  );

  it.live(
    "rejects a valid TLS peer with a wrong UID without failing over",
    Effect.fnUntraced(function* () {
      const first = yield* endpoint(reply("wrong-fixture-uid"));
      const second = yield* endpoint();
      const result = yield* smoke([first.url, second.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "wrong-cluster",
        endpoints: [{ status: "wrong-cluster" }],
      });
      expect(first.calls).toEqual([`GET ${identity}`]);
      expect(second.calls).toEqual([]);
      expect(result.stdout).not.toContain("selected");
    })
  );

  it.live.each([401, 403])(
    "hard-stops on HTTP %i rather than trying the next endpoint",
    Effect.fnUntraced(function* (status) {
      const first = yield* endpoint((req, res) => {
        res.writeHead(req.url === identity ? status : 200).end();
      });
      const second = yield* endpoint();
      const result = yield* smoke([first.url, second.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "auth-error",
        endpoints: [{ status: "permission-failure" }],
      });
      expect(second.calls).toEqual([]);
    })
  );

  it.live(
    "does not follow redirects or select an earlier healthy endpoint after a hard stop",
    Effect.fnUntraced(function* () {
      const healthy = yield* endpoint();
      const redirect = yield* endpoint((_, res) => {
        res.writeHead(302, { Location: healthy.url }).end();
      });
      const result = yield* smoke([healthy.url, redirect.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "trust-error",
        endpoints: [{ status: "healthy" }, { status: "trust-error" }],
      });
      expect(healthy.calls).toEqual([`GET ${identity}`, "GET /readyz"]);
      expect(result.stdout).not.toContain("selected");
    })
  );

  it.live(
    "distinguishes endpoints that are all down",
    Effect.fnUntraced(function* () {
      const down = yield* endpoint((req, res) => {
        if (req.url === "/readyz") {
          res.writeHead(503).end();
        } else {
          reply()(req, res);
        }
      });
      const result = yield* smoke([yield* blocked(), down.url]);
      expect(result.code).toBe(1);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "all-down",
        endpoints: [{ status: "unreachable" }, { status: "unreachable" }],
      });
      expect(down.calls).toEqual([`GET ${identity}`, "GET /readyz"]);
    })
  );

  it.live(
    "bounds a hanging identity response and continues to an available endpoint",
    Effect.fnUntraced(function* () {
      const hanging = yield* endpoint((req, res) => {
        if (req.url === identity) {
          res.write("partial response");
        } else {
          res.end("ok");
        }
      });
      const healthy = yield* endpoint();
      const result = yield* smoke([hanging.url, healthy.url], { timeout: 250 });
      expect(result.code).toBe(0);
      expect(parseReport(result.stdout)).toMatchObject({
        status: "single-server-degraded",
        endpoints: [{ status: "timeout" }, { status: "healthy" }],
      });
      expect(hanging.calls).toEqual([`GET ${identity}`]);
    })
  );

  it.live.each([
    ["non-homelab context", { allowlist: { context: "other" } }],
    [
      "YAML with an unsupported directive",
      { kubeconfigPrefix: `%UNKNOWN ${fixtureToken}\n---\n` },
    ],
    ["empty allowlist", { allowlist: { endpoints: [] } }],
    [
      "cleartext endpoint",
      {
        allowlist: {
          endpoints: [{ url: "http://127.0.0.1", kind: "lan-vip" }],
        },
      },
    ],
    ["insecure TLS", { cluster: { "insecure-skip-tls-verify": true } }],
    [
      "inherited TLS name override",
      { cluster: { "tls-server-name": "fixture" } },
    ],
    ["CA mismatch", { allowlist: { caSha256: "0".repeat(64) } }],
    ["exec", { user: { token: fixtureToken, exec: { command: "not-run" } } }],
    ["auth-provider", { user: { "auth-provider": { name: "not-run" } } }],
  ] satisfies readonly [string, FixtureOptions][])(
    "rejects %s before any HTTP request",
    Effect.fnUntraced(function* ([, options]) {
      const peer = yield* endpoint();
      const result = yield* smoke([peer.url], options);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toBe("");
      expect(peer.calls).toEqual([]);
    })
  );

  it.live.each(["--kubeconfig", "--context", "--allowlist"])(
    "does not use defaults when %s is missing",
    Effect.fnUntraced(function* (flag) {
      const peer = yield* endpoint();
      const result = yield* smoke([peer.url], {
        ambient: true,
        args: (args) =>
          args.filter((arg, i) => arg !== flag && args[i - 1] !== flag),
      });
      expect(result).toMatchObject({ code: 2, stdout: "" });
      expect(result.stderr).toContain("usage: api-endpoint");
      expect(peer.calls).toEqual([]);
    })
  );
});
