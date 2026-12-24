import { isIPv4 } from "node:net";
import { isDeepStrictEqual } from "node:util";

import { expectSuccess, Process } from "@homelab/process";
import { Console, Data, Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

const metadata = {
  name: "email-classifier-gpu-route",
  namespace: "email-agent",
};

const Route = Schema.Struct({
  address: Schema.String.check(
    Schema.makeFilter(
      (address) =>
        (isIPv4(address) &&
          /^100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./u.test(address)) ||
        "address must be an IPv4 Tailscale address"
    )
  ),
  hostname: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9.-]*\.ts\.net$/u, {
      message: "hostname must be a tailnet .ts.net DNS name",
    })
  ),
});

const decodeRoute = Schema.decodeUnknownEffect(Route);
const encodeManifest = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const readConfigMap = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Unknown }))
);
const readNetworkPolicy = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      spec: Schema.Struct({
        egress: Schema.Unknown,
        podSelector: Schema.Unknown,
        policyTypes: Schema.Unknown,
      }),
    })
  )
);

class RouteVerificationError extends Data.TaggedError(
  "RouteVerificationError"
)<{
  readonly message: string;
}> {}

export const configureRoute = Effect.fnUntraced(function* configureRoute(
  input: typeof Route.Type
) {
  const data = yield* decodeRoute(input);
  const process = yield* Process;
  const spec = {
    egress: [
      {
        ports: [{ port: 8443, protocol: "TCP" }],
        to: [{ ipBlock: { cidr: `${data.address}/32` } }],
      },
    ],
    podSelector: { matchLabels: { app: "email-classifier" } },
    policyTypes: ["Egress"],
  };
  const manifest = {
    apiVersion: "v1",
    items: [
      { apiVersion: "v1", data, kind: "ConfigMap", metadata },
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata,
        spec,
      },
    ],
    kind: "List",
  };

  yield* process
    .run({
      args: [
        "--namespace",
        metadata.namespace,
        "apply",
        "--server-side",
        "--field-manager=email-gpu-route",
        "-f",
        "-",
      ],
      command: "kubectl",
      stdin: yield* encodeManifest(manifest),
    })
    .pipe(Effect.flatMap(expectSuccess));

  for (const kind of ["configmap", "networkpolicy"] as const) {
    const { stdout } = yield* process
      .run({
        args: [
          "-n",
          metadata.namespace,
          "get",
          kind,
          metadata.name,
          "-o",
          "json",
        ],
        command: "kubectl",
      })
      .pipe(Effect.flatMap(expectSuccess));
    const matches =
      kind === "configmap"
        ? isDeepStrictEqual((yield* readConfigMap(stdout)).data, data)
        : isDeepStrictEqual((yield* readNetworkPolicy(stdout)).spec, spec);
    if (!matches) {
      return yield* new RouteVerificationError({
        message: `Unexpected configuration in ${kind} ${metadata.name}`,
      });
    }
    yield* Console.log(`VERIFIED ${kind} ${metadata.name}`);
  }
});

export const configureRouteCli = Command.make(
  "configure-route",
  {
    address: Flag.String("address").pipe(
      Flag.withDescription("GPU node Tailscale IPv4 address")
    ),
    hostname: Flag.String("hostname").pipe(
      Flag.withDescription("GPU node certificate DNS name")
    ),
  },
  configureRoute
).pipe(Command.run({ version: "0.1.0" }));
