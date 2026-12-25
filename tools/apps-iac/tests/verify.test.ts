import { NodeServices } from "@effect/platform-node";
import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { expect, layer } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Schema } from "effect";

import { fakeSpawner } from "../../bootstrap-iac/tests/fake-spawner.ts";
import { renderApps } from "../src/stack.ts";
import { verify } from "../src/verify.ts";
import { PrewarmedKustomizeCache } from "./kustomize-cache.ts";

const RENDER_TIMEOUT = 60_000;
const decodeList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Unknown) }))
);
const Render = PrewarmedKustomizeCache.pipe(
  Layer.provide(ProcessLive),
  Layer.provideMerge(NodeServices.layer)
);

const npm = (action: string, stage: string) =>
  `npm exec -- alchemy ${action} --config alchemy.run.ts --stage ${stage}-123 --yes --no-input`;
const get = "kubectl get -o name -f -";
const dryRun =
  "kubectl apply --server-side --dry-run=server --field-manager=alchemy --force-conflicts -f -";

const run = (fails: (call: string) => boolean = () => false) =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const inputs: string[] = [];
    const spawner = fakeSpawner(({ command, args, options }, input) => {
      const call = [command, ...args].join(" ");
      calls.push(call);
      if (input !== undefined) {
        inputs.push(input);
      }
      expect(options.env?.["KUBECONFIG"]).toMatch(/apps-iac-.*\/kubeconfig$/u);
      expect(options.env?.["APPS_INCLUDE_DEPLOYER_TARGETS"]).toBe("true");
      expect(options.env?.["APPS_IMAGE_DIGESTS"]).toBeUndefined();
      expect(options.env?.["APPS_ONLY_KINDS"]).toBeUndefined();
      expect(options.env?.["BOOTSTRAP_LOCAL_CLUSTER"]).toBe("apps-iac");
      return { code: fails(call) ? 1 : 0 };
    });
    const exit = yield* verify(
      { APPS_IMAGE_DIGESTS: "{}", APPS_ONLY_KINDS: "Role" },
      123
    ).pipe(Effect.provide([spawner, nodeFileSystem]), Effect.exit);
    return { calls, exit, inputs };
  });

layer(Render, { timeout: "60 seconds" })("apps IaC verification", (test) => {
  test.effect(
    "applies every object, then redeploys with fresh state",
    () =>
      Effect.gen(function* () {
        const { calls, exit, inputs } = yield* run();
        expect(exit._tag).toBe("Success");
        expect(calls).toEqual([
          npm("deploy", "verify"),
          npm("deploy --force", "verify"),
          get,
          dryRun,
          npm("deploy --force", "redeploy"),
          get,
          dryRun,
          npm("destroy", "verify"),
          npm("destroy", "redeploy"),
          npm("destroy", "verify"),
        ]);
        const expected = (yield* renderApps({
          includeDeployerTargets: true,
        })).flat();
        for (const input of inputs) {
          expect((yield* decodeList(input)).items).toEqual(expected);
        }
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "fails on a missing object and still destroys what it deployed",
    () =>
      Effect.gen(function* () {
        const { calls, exit } = yield* run((call) => call === get);
        expect(exit._tag).toBe("Failure");
        expect(calls).not.toContain(npm("deploy --force", "redeploy"));
        expect(calls.slice(-3)).toEqual([
          "kubectl get pods -A",
          npm("destroy", "verify"),
          npm("destroy", "verify"),
        ]);
      }),
    RENDER_TIMEOUT
  );
});
