import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { verify } from "../src/verify.ts";
import { fakeSpawner } from "./fake-spawner.ts";

const checks = [
  "get priorityclass homelab-platform homelab-batch",
  "-n external-secrets rollout status deploy/external-secrets --timeout=180s",
  "-n external-secrets rollout status deploy/external-secrets-webhook --timeout=180s",
  "-n external-secrets rollout status deploy/external-secrets-cert-controller --timeout=180s",
  "-n cosign-system rollout status deploy/policy-controller-webhook --timeout=180s",
  "-n cnpg-system rollout status deploy/cnpg-controller-manager --timeout=180s",
  "-n cert-manager rollout status deploy/cert-manager-webhook --timeout=180s",
  "-n cnpg-system rollout status deploy/barman-cloud --timeout=180s",
  "get mutatingwebhookconfiguration policy.sigstore.dev -o jsonpath={.webhooks[*].matchConditions[*].name}",
  "get mutatingwebhookconfiguration policy.sigstore.dev -o jsonpath={.metadata.managedFields[*].manager}",
  "get validatingwebhookconfiguration policy.sigstore.dev -o jsonpath={.metadata.managedFields[*].manager}",
  "-n tailscale get deploy/operator",
  "explain proxyclass.spec.statefulSet.pod.nodeSelector --api-version=tailscale.com/v1alpha1",
  "get proxyclass homelab homelab-core-standalone homelab-ingress",
  "-n external-secrets get networkpolicy/allow-webhook",
  "-n cnpg-system get networkpolicy/allow-webhook",
  "-n cert-manager get networkpolicy/allow-webhook",
  "-n cosign-system get networkpolicy/allow-webhook",
  "-n cnpg-system get networkpolicy/allow-barman-cloud",
  "create --dry-run=server -f -",
];

const npm = (action: string, stage: string) =>
  `npm exec -- alchemy ${action} --config alchemy.run.ts --stage ${stage}-123 --yes --no-input`;

it.effect("checks the operators before and after adopting by kubeconfig", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const spawner = fakeSpawner(({ command, args, options }, input) => {
      calls.push([command, ...args].join(" "));
      expect(options.cwd).toMatch(/\/tools\/bootstrap-iac\/$/u);
      expect(options.env?.["KUBECONFIG"]).toMatch(
        /bootstrap-iac-.*\/kubeconfig$/u
      );
      expect(options.env?.["ALCHEMY_TELEMETRY_DISABLED"]).toBe("1");
      expect(options.env?.["BOOTSTRAP_LOCAL_CLUSTER"]).toBe(
        args.includes("adopt-123") ? undefined : "verify-test"
      );
      if (args.includes("--dry-run=server")) {
        expect(JSON.parse(input ?? "")).toEqual({
          apiVersion: "external-secrets.io/v1",
          kind: "SecretStore",
          metadata: { name: "probe", namespace: "default" },
          spec: { provider: { fake: { data: [] } } },
        });
      } else {
        expect(input).toBeUndefined();
      }
      return {
        output: String(args.at(-1)).includes("matchConditions")
          ? "exclude-status"
          : "policy-controller",
      };
    });
    yield* verify({ BOOTSTRAP_LOCAL_CLUSTER: "verify-test" }, 123).pipe(
      Effect.provide([spawner, nodeFileSystem])
    );
    expect(calls).toEqual([
      npm("deploy", "verify"),
      ...checks.map((args) => `kubectl ${args}`),
      npm("deploy --force", "adopt"),
      ...checks.map((args) => `kubectl ${args}`),
      npm("destroy", "adopt"),
      npm("destroy", "verify"),
    ]);
  })
);

it.effect(
  "stops before adoption when the ProxyClass CRD lacks nodeSelector",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const spawner = fakeSpawner(({ command, args }) => {
        calls.push([command, ...args].join(" "));
        if (args.includes("explain")) {
          return { code: 1, output: "field nodeSelector does not exist" };
        }
        return {
          output: String(args.at(-1)).includes("matchConditions")
            ? "exclude-status"
            : "",
        };
      });
      const error = yield* verify({}, 123).pipe(
        Effect.provide([spawner, nodeFileSystem]),
        Effect.flip
      );
      expect(error.message).toContain(
        "proxyclass.spec.statefulSet.pod.nodeSelector"
      );
      expect(calls).not.toContain(npm("deploy --force", "adopt"));
    })
);

it.effect.each([
  { conditions: "", managers: "", problem: "lacks exclude-status" },
  {
    conditions: "exclude-status",
    managers: "policy-controller alchemy",
    problem: "alchemy manages fields of the validating image webhook",
  },
])(
  "rejects invalid webhook configuration: $problem",
  ({ conditions, managers, problem }) =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const spawner = fakeSpawner(({ command, args }) => {
        calls.push([command, ...args].join(" "));
        if (String(args.at(-1)).includes("matchConditions")) {
          return { output: conditions };
        }
        return args.includes("validatingwebhookconfiguration")
          ? { output: managers }
          : {};
      });
      const error = yield* verify({}, 123).pipe(
        Effect.provide([spawner, nodeFileSystem]),
        Effect.flip
      );
      expect(error._tag).toBe("VerifyError");
      expect(error.message).toContain(problem);
      expect(calls).not.toContain(npm("deploy --force", "adopt"));
      expect(calls.slice(-2)).toEqual([
        "kubectl get pods -A",
        npm("destroy", "verify"),
      ]);
    })
);

it.effect("attempts to destroy both stages if forced adoption fails", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const spawner = fakeSpawner(({ command, args }) => {
      calls.push([command, ...args].join(" "));
      if (args.includes("--force")) {
        return { code: 1 };
      }
      return {
        output: String(args.at(-1)).includes("matchConditions")
          ? "exclude-status"
          : "",
      };
    });
    const error = yield* verify({}, 123).pipe(
      Effect.provide([spawner, nodeFileSystem]),
      Effect.flip
    );
    expect(error._tag).toBe("KindCommandError");
    expect(calls.slice(-4)).toEqual([
      npm("deploy --force", "adopt"),
      "kubectl get pods -A",
      npm("destroy", "adopt"),
      npm("destroy", "verify"),
    ]);
  })
);
