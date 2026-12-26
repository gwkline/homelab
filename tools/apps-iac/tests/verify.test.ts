import { existsSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { expect, layer } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Cause, Effect, Layer, Schema } from "effect";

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
    const stages: string[] = [];
    const kubeconfigs = new Set<string>();
    const spawner = fakeSpawner(({ command, args, options }, input) => {
      const call = [command, ...args].join(" ");
      calls.push(call);
      if (command === "npm") {
        const workspace = path.basename(options.cwd ?? "");
        stages.push(`${workspace}: ${call}`);
      }
      if (input !== undefined) {
        inputs.push(input);
      }
      const kubeconfig = options.env?.["KUBECONFIG"];
      expect(kubeconfig).toMatch(/apps-iac-.*\/kubeconfig$/u);
      if (typeof kubeconfig === "string") {
        kubeconfigs.add(kubeconfig);
      }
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
    for (const kubeconfig of kubeconfigs) {
      expect(existsSync(path.dirname(kubeconfig))).toBe(false);
    }
    return { calls, exit, inputs, stages };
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

  const bootstrapDeploy = npm("deploy", "verify");
  const appDeploy = npm("deploy --force", "verify");
  const redeploy = npm("deploy --force", "redeploy");
  const destroyVerify = npm("destroy", "verify");
  const destroyRedeploy = npm("destroy", "redeploy");
  const diagnostics = "kubectl get pods -A";

  for (const { title, failure, calls: expectedCalls, destroyStages } of [
    {
      title: "a server-side dry run fails",
      failure: dryRun,
      calls: [
        bootstrapDeploy,
        appDeploy,
        get,
        dryRun,
        diagnostics,
        destroyVerify,
        destroyVerify,
      ],
      destroyStages: [
        `apps-iac: ${destroyVerify}`,
        `bootstrap-iac: ${destroyVerify}`,
      ],
    },
    {
      title: "the fresh-state app deploy fails",
      failure: redeploy,
      calls: [
        bootstrapDeploy,
        appDeploy,
        get,
        dryRun,
        redeploy,
        diagnostics,
        destroyVerify,
        destroyRedeploy,
        destroyVerify,
      ],
      destroyStages: [
        `apps-iac: ${destroyVerify}`,
        `apps-iac: ${destroyRedeploy}`,
        `bootstrap-iac: ${destroyVerify}`,
      ],
    },
    {
      title: "bootstrap acquisition fails",
      failure: bootstrapDeploy,
      calls: [bootstrapDeploy, diagnostics, destroyVerify],
      destroyStages: [`bootstrap-iac: ${destroyVerify}`],
    },
  ]) {
    test.effect(
      `preserves the failure and cleans only attempted stages when ${title}`,
      () =>
        Effect.gen(function* checkFailureCleanup() {
          const { calls, exit, stages } = yield* run(
            (call) => call === failure
          );
          expect(exit._tag).toBe("Failure");
          if (exit._tag === "Failure") {
            expect(Cause.pretty(exit.cause)).toContain(
              `${failure} failed (exit 1)`
            );
          }
          expect(calls).toEqual(expectedCalls);
          expect(
            stages.filter((stage) => stage.includes(" alchemy destroy "))
          ).toEqual(destroyStages);
        }),
      RENDER_TIMEOUT
    );
  }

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
