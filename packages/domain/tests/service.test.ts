import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Service } from "../src/service.ts";

const decode = Schema.decodeUnknownResult(Service);
const encode = Schema.encodeSync(Service);

// Projections of Services this cluster runs, shaped as the API returns
// them. The addresses are the ones recorded in docs; the timestamps stand
// in for the API's creationTimestamp on those objects.
const panelHttp = {
  clusterIp: "10.43.134.58",
  clusterIps: ["10.43.134.58"],
  created: "2026-11-19T18:24:07Z",
  externalIps: [],
  externalName: null,
  externalTrafficPolicy: null,
  internalTrafficPolicy: "Cluster",
  ipFamilies: ["IPv4"],
  ipFamilyPolicy: "SingleStack",
  loadBalancer: [],
  name: "console-http",
  namespace: "agents",
  ports: [
    {
      name: "http",
      nodePort: null,
      port: 3000,
      protocol: "TCP",
      targetPort: "http",
    },
    {
      name: "tailnet",
      nodePort: null,
      port: 3001,
      protocol: "TCP",
      targetPort: "tailnet",
    },
  ],
  selector: { app: "console" },
  sessionAffinity: "None",
  type: "ClusterIP",
} as const;

const victoriametrics = {
  clusterIp: "10.43.73.168",
  clusterIps: ["10.43.73.168"],
  created: "2026-11-19T18:24:07Z",
  externalIps: [],
  externalName: null,
  externalTrafficPolicy: null,
  internalTrafficPolicy: "Cluster",
  ipFamilies: ["IPv4"],
  ipFamilyPolicy: "SingleStack",
  loadBalancer: [],
  name: "victoriametrics",
  namespace: "agents",
  ports: [
    {
      name: "http",
      nodePort: null,
      port: 8428,
      protocol: "TCP",
      targetPort: "http",
    },
  ],
  selector: { app: "victoriametrics" },
  sessionAffinity: "None",
  type: "ClusterIP",
} as const;

// A headless Service keeps the API's literal "None" instead of a VIP.
const lokiHeadless = {
  clusterIp: "None",
  clusterIps: ["None"],
  created: "2026-11-19T18:24:07Z",
  externalIps: [],
  externalName: null,
  externalTrafficPolicy: null,
  internalTrafficPolicy: "Cluster",
  ipFamilies: ["IPv4"],
  ipFamilyPolicy: "SingleStack",
  loadBalancer: [],
  name: "loki-headless",
  namespace: "agents",
  ports: [
    {
      name: "http",
      nodePort: null,
      port: 3100,
      protocol: "TCP",
      targetPort: "http",
    },
  ],
  selector: { app: "loki" },
  sessionAffinity: "None",
  type: "ClusterIP",
} as const;

const samples = [panelHttp, victoriametrics, lokiHeadless];

it("decodes the cluster's Service projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a headless Service keeps the literal None rather than an invented VIP", () => {
  const decoded = Result.getOrThrow(decode(lokiHeadless));
  assert.equal(decoded.clusterIp, "None");
  assert.deepEqual(decoded.clusterIps, ["None"]);
});

it("an ExternalName Service has no address, selector or port policy", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...panelHttp,
      clusterIp: null,
      clusterIps: [],
      externalName: "db.example.internal",
      internalTrafficPolicy: null,
      name: "pg-primary-rw",
      ports: [],
      selector: {},
      type: "ExternalName",
    })
  );
  assert.equal(decoded.externalName, "db.example.internal");
  assert.equal(decoded.clusterIp, null);
  assert.deepEqual(decoded.selector, {});
  assert.equal(decoded.internalTrafficPolicy, null);
});

it("a LoadBalancer keeps every address the balancer assigned", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...panelHttp,
      externalTrafficPolicy: "Local",
      loadBalancer: [
        { hostname: "executor.tailnet.example", ip: null, ipMode: "VIP" },
      ],
      name: "executor-tailnet",
      ports: [
        {
          name: "https",
          nodePort: 30_443,
          port: 443,
          protocol: "TCP",
          targetPort: "http",
        },
      ],
      type: "LoadBalancer",
    })
  );
  assert.equal(decoded.externalTrafficPolicy, "Local");
  assert.deepEqual(decoded.loadBalancer, [
    { hostname: "executor.tailnet.example", ip: null, ipMode: "VIP" },
  ]);
  assert.equal(decoded.ports[0]?.nodePort, 30_443);
});

it("a target port stays the number or name the API gave", () => {
  const byNumber = Result.getOrThrow(
    decode({
      ...victoriametrics,
      ports: [
        {
          name: "http",
          nodePort: null,
          port: 8428,
          protocol: "TCP",
          targetPort: 8428,
        },
      ],
    })
  );
  assert.equal(byNumber.ports[0]?.targetPort, 8428);

  const byName = Result.getOrThrow(decode(victoriametrics));
  assert.equal(byName.ports[0]?.targetPort, "http");
});

it("an unknown service type is rejected, never carried as a string", () => {
  const decoded = decode({ ...victoriametrics, type: "Ingress" });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown protocol is rejected", () => {
  for (const protocol of ["tcp", "ICMP", ""]) {
    const decoded = decode({
      ...victoriametrics,
      ports: [{ ...victoriametrics.ports[0], protocol }],
    });
    assert.isTrue(Result.isFailure(decoded), protocol);
  }
});

it("an unknown session affinity or traffic policy is rejected", () => {
  for (const sample of [
    { ...victoriametrics, sessionAffinity: "Cookie" },
    { ...victoriametrics, externalTrafficPolicy: "Any" },
    { ...victoriametrics, internalTrafficPolicy: "Any" },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("an unknown IP family, policy or balancer mode is rejected", () => {
  for (const sample of [
    { ...victoriametrics, ipFamilies: ["IPv5"] },
    { ...victoriametrics, ipFamilyPolicy: "DualStack" },
    {
      ...victoriametrics,
      loadBalancer: [{ hostname: "x", ip: null, ipMode: "Direct" }],
    },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...victoriametrics, created: undefined },
    { ...victoriametrics, name: undefined },
    { ...victoriametrics, namespace: undefined },
    { ...victoriametrics, ports: undefined },
    { ...victoriametrics, selector: undefined },
    { ...victoriametrics, type: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("services round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
