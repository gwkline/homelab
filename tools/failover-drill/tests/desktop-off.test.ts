import { expect, it } from "@effect/vitest";
import { Process } from "@homelab/process";
import { Effect } from "effect";
import { vi } from "vitest";

import { DesktopHttps } from "../src/desktop-https.ts";
import { desktopOff } from "../src/desktop-off.ts";
import type { CoreRoute } from "../src/desktop-off.ts";

const ingresses = [
  ["agents", "executor", "executor", "/health", { status: "ok" }],
  [
    "agents",
    "console",
    "console-http",
    "/api/tools",
    { tools: [{ name: "classify_email" }] },
  ],
  [
    "agents",
    "t3code-0",
    "t3code-0",
    "/.well-known/t3/environment",
    { environmentId: "synthetic", serverVersion: "0.1.14" },
  ],
  [
    "work",
    "work-t3code-0",
    "work-t3code-0",
    "/.well-known/t3/environment",
    { environmentId: "synthetic", serverVersion: "0.1.14" },
  ],
  [
    "email-agent",
    "email-classifier",
    "email-classifier",
    "/readyz",
    { ok: true },
  ],
  [
    "agents",
    "knowledge",
    "knowledge-retrieval-http",
    "/readyz",
    { status: "ok" },
  ],
] as const;

const ready = (status: string) => ({ conditions: [{ status, type: "Ready" }] });
const node = (name: string, status: string) => ({
  metadata: { name },
  spec: {},
  status: ready(status),
});

const hostFor = (name: string) => `${name}.fixture.ts.net`;
const proxy = (
  namespace: string,
  ingress: string,
  nodeName: string,
  terminating = false
) => ({
  metadata: {
    ...(terminating ? { deletionTimestamp: "2026-01-01T00:00:00Z" } : {}),
    labels: {
      "tailscale.com/parent-resource": ingress,
      "tailscale.com/parent-resource-ns": namespace,
      "tailscale.com/parent-resource-type": "ingress",
    },
    name: "proxy",
    uid: `${ingress}-${nodeName}`,
  },
  spec: { containers: [{ name: "tailscale" }], nodeName },
  status: ready("True"),
});

interface Fixture {
  readonly desktopStatus?: string;
  readonly proxyOnDesktop?: "terminating" | "offline" | "both";
  readonly stderr?: string;
  readonly empty?: boolean;
  readonly terminateEndpoint?: boolean;
  readonly respond?: (name: string) => Response | undefined;
}

const check = (fixture: Fixture, selection: readonly CoreRoute[] = []) =>
  Effect.gen(function* sample() {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((url, options) => {
        const route = ingresses.find(
          ([, name, , path]) => url === `https://${hostFor(name)}${path}`
        );
        expect(route).toBeDefined();
        expect(options?.redirect).toBe("manual");
        if (route?.[1] === "console") {
          expect(options?.headers).toEqual({
            Origin: `https://${hostFor("console")}`,
          });
        }
        return Promise.resolve(
          fixture.respond?.(route?.[1] ?? "") ?? Response.json(route?.[4])
        );
      });
    try {
      const report = yield* desktopOff("fixture", selection).pipe(
        Effect.provide(DesktopHttps.layer),
        Effect.provideService(Process, {
          run: ({ args, command }) => {
            const [verb, resource, , namespace, , selector, ...rest] =
              args.slice(3);
            expect(command).toBe("kubectl");
            expect(verb).toBe("get");
            expect(args.slice(-2)).toEqual(["-o", "json"]);
            const route = ingresses.find(
              ([ns, name, service]) =>
                ns === namespace &&
                (selector === `metadata.name=${name}` ||
                  selector === `kubernetes.io/service-name=${service}`)
            );
            const [, ingress, service] = route ?? [];
            const items = (() => {
              switch (resource) {
                case "nodes": {
                  return [
                    node("agent-1", "True"),
                    ...(fixture.desktopStatus
                      ? [node("gkline-desktop", fixture.desktopStatus)]
                      : []),
                  ];
                }
                case "pods": {
                  expect(namespace).toBe("tailscale");
                  expect(selector).toBe(
                    "tailscale.com/parent-resource-type=ingress"
                  );
                  expect(rest).toEqual(["-o", "json"]);
                  return ingresses.flatMap(([ns, name]) => [
                    ...(fixture.proxyOnDesktop
                      ? [
                          proxy(
                            ns,
                            name,
                            "gkline-desktop",
                            fixture.proxyOnDesktop !== "offline"
                          ),
                        ]
                      : []),
                    ...(!fixture.proxyOnDesktop ||
                    fixture.proxyOnDesktop === "both"
                      ? [proxy(ns, name, "agent-1")]
                      : []),
                  ]);
                }
                case "ingresses": {
                  expect(ingress).toBeDefined();
                  return [
                    {
                      metadata: {
                        name: ingress,
                        annotations: {
                          "tailscale.com/proxy-class":
                            "homelab-core-standalone",
                        },
                      },
                      spec: {
                        defaultBackend: { service: { name: service } },
                        ingressClassName: "tailscale",
                      },
                      status: {
                        loadBalancer: {
                          ingress: [{ hostname: hostFor(ingress ?? "") }],
                        },
                      },
                    },
                  ];
                }
                case "endpointslices": {
                  expect(service).toBeDefined();
                  return [
                    {
                      metadata: {
                        labels: { "kubernetes.io/service-name": service },
                      },
                      endpoints: [
                        {
                          conditions: {
                            ready: true,
                            terminating: fixture.terminateEndpoint ?? false,
                          },
                          nodeName: "agent-1",
                        },
                      ],
                    },
                  ];
                }
                default: {
                  expect.unreachable("unexpected Kubernetes resource");
                }
              }
            })();
            return Effect.succeed({
              command,
              exitCode: fixture.stderr ? 1 : 0,
              stderr: fixture.stderr ?? "",
              stdout: JSON.stringify({ items: fixture.empty ? [] : items }),
            });
          },
        })
      );
      return { calls: fetch.mock.calls.length, report };
    } finally {
      fetch.mockRestore();
    }
  });

it.effect.each([
  ["absent", undefined],
  ["not-ready", "False"],
  ["not-ready", "Unknown"],
])(
  "verifies every standalone core route with desktop %s (%s)",
  ([desktop, desktopStatus]) =>
    Effect.gen(function* healthy() {
      const { calls, report } = yield* check(
        desktopStatus === undefined ? {} : { desktopStatus }
      );
      expect(calls).toBe(6);
      expect(report).toMatchObject({
        nodes: { agent1: "ready", desktop },
        routes: Array.from({ length: 6 }, () =>
          expect.objectContaining({
            healthy: true,
            https: { state: "healthy", status: 200 },
            proxies: [{ placement: "agent-1", state: "ready" }],
            readyEndpoints: 1,
            readyOffDesktop: 1,
          })
        ),
        status: "healthy",
      });
    })
);

it.effect("does not verify when gkline-desktop is Ready", () =>
  Effect.gen(function* desktopStillReady() {
    const { report } = yield* check({ desktopStatus: "True" }, ["executor"]);
    expect(report).toMatchObject({
      nodes: { agent1: "ready", desktop: "ready" },
      routes: [{ healthy: true, route: "executor" }],
      status: "not-verified",
    });
  })
);

it.effect.each(["offline", "terminating", "both"] as const)(
  "reports a desktop proxy with %s placement separately from ready backends and any replacement",
  (proxyOnDesktop) =>
    Effect.gen(function* staleProxy() {
      const { calls, report } = yield* check(
        { desktopStatus: "Unknown", proxyOnDesktop },
        ["executor"]
      );
      expect(calls).toBe(1);
      expect(report).toMatchObject({
        routes: [
          {
            healthy: proxyOnDesktop === "both",
            proxies: [
              {
                placement: "desktop",
                state: proxyOnDesktop === "offline" ? "offline" : "terminating",
              },
              ...(proxyOnDesktop === "both"
                ? [{ placement: "agent-1", state: "ready" }]
                : []),
            ],
            readyEndpoints: 1,
            readyOffDesktop: 1,
            route: "executor",
          },
        ],
        status: proxyOnDesktop === "both" ? "healthy" : "not-verified",
      });
    })
);

it.effect.each([
  ["console", "<html>shell</html>", "text/html"],
  ["t3code", "<html>shell</html>", "application/json"],
  ["work-t3code", "{}", "application/json"],
  ["executor", '{"status":"degraded"}', "application/json"],
] as const)("rejects a false HTTP 200 on %s", ([route, body, type]) =>
  Effect.gen(function* falseSuccess() {
    const { report } = yield* check(
      {
        respond: () =>
          new Response(body, { headers: { "content-type": type } }),
      },
      [route]
    );
    expect(report).toMatchObject({
      routes: [
        {
          healthy: false,
          https: { state: "invalid-response", status: 200 },
          route,
        },
      ],
      status: "not-verified",
    });
  })
);

it.effect("reports a Console API authorization failure as an HTTP error", () =>
  Effect.gen(function* unauthorized() {
    const { report } = yield* check(
      { respond: () => new Response(null, { status: 403 }) },
      ["console"]
    );
    expect(report).toMatchObject({
      routes: [{ healthy: false, https: { state: "http-error", status: 403 } }],
      status: "not-verified",
    });
  })
);

it.effect("rejects an empty census and endpoints that are terminating", () =>
  Effect.gen(function* missingEvidence() {
    const { calls, report } = yield* check({ empty: true }, ["executor"]);
    expect(calls).toBe(0);
    expect(report).toMatchObject({
      nodes: { agent1: "absent", desktop: "absent" },
      routes: [
        {
          healthy: false,
          https: { state: "missing-ingress" },
          proxies: [],
          readyOffDesktop: 0,
        },
      ],
      status: "not-verified",
    });
    const terminating = yield* check({ terminateEndpoint: true }, ["executor"]);
    expect(terminating.report).toMatchObject({
      routes: [{ healthy: false, readyEndpoints: 0, readyOffDesktop: 0 }],
      status: "not-verified",
    });
  })
);

it.effect.each([
  [
    "The connection to the server fixture.invalid was refused",
    "api-unreachable",
  ],
  ["Error from server (Forbidden): denied", "api-error"],
] as const)(
  "classifies failed Kubernetes reads (%s) without probing",
  ([stderr, status]) =>
    Effect.gen(function* unavailable() {
      const { calls, report } = yield* check({ stderr });
      expect(calls).toBe(0);
      expect(report).toEqual({
        message:
          "kubectl get failed; check cluster connectivity, context and permissions",
        status,
      });
    })
);
