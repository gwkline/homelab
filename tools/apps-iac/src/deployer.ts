import path from "node:path";

import * as Kubernetes from "@alchemy.run/kubernetes";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Data, Effect, Layer, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";

import { deployerTargets } from "./deployer-boundary.ts";
import {
  imageRepo,
  kustomize,
  objectId,
  pinImages,
  workloadImages,
} from "./objects.ts";
import type { ImageDigests, KubeObject } from "./objects.ts";

export { deployerTargets } from "./deployer-boundary.ts";
export { ImageDigests } from "./objects.ts";
export type { KubeObject } from "./objects.ts";

export const renderDeployerBatches = Effect.fnUntraced(
  function* renderDeployerBatches(cwd: string) {
    const regular: KubeObject[] = [];
    const desktop: KubeObject[] = [];
    for (const [base, kinds] of Object.entries(deployerTargets)) {
      const batch = base === "deploy/t3code-desktop/base" ? desktop : regular;
      batch.push(
        ...(yield* kustomize(base, cwd)).filter(({ kind }) =>
          kinds.includes(kind)
        )
      );
    }
    return { desktop, regular };
  }
);

const profileFile = "profile.json";
const ProfileData = Schema.Record(Schema.String, Schema.String);
const Profile = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ image: Schema.String }), [
    Schema.Record(Schema.String, Schema.Json),
  ])
);

const factoryProfile = Effect.fnUntraced(function* factoryProfile(
  object: KubeObject
) {
  if (
    object.kind !== "ConfigMap" ||
    !object.metadata.name.startsWith("factory-profile-")
  ) {
    return;
  }
  const data = yield* Schema.decodeUnknownEffect(ProfileData)(object["data"]);
  const profile = yield* Schema.decodeUnknownEffect(Profile)(data[profileFile]);
  return { data, profile };
});

export const deployerImageRepos = Effect.fnUntraced(
  function* deployerImageRepos(objects: readonly KubeObject[]) {
    const repos = new Set<string>();
    for (const object of objects) {
      const factory = yield* factoryProfile(object);
      const images = factory
        ? [factory.profile.image]
        : yield* workloadImages(object);
      for (const image of images) {
        if (/^ghcr\.io\/gwkline\/homelab\/[a-z0-9/-]+:latest$/u.test(image)) {
          repos.add(imageRepo(image));
        }
      }
    }
    return [...repos].toSorted();
  }
);

export const pinDeployerImages = (
  objects: readonly KubeObject[],
  pins: ImageDigests
) =>
  Effect.forEach(objects, (object) =>
    Effect.gen(function* pinDeployerImage() {
      const factory = yield* factoryProfile(object);
      if (!factory) {
        return yield* pinImages(object, pins);
      }
      const repo = imageRepo(factory.profile.image);
      const image = Object.hasOwn(pins, repo) ? pins[repo] : undefined;
      return image
        ? {
            ...object,
            data: {
              ...factory.data,
              [profileFile]: yield* Schema.encodeEffect(Profile)({
                ...factory.profile,
                image,
              }),
            },
          }
        : object;
    })
  );

const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount";
const encodeKubeconfig = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Json)
);

class KubeconfigError extends Data.TaggedError("KubeconfigError")<{
  readonly message: string;
}> {}

export const resolveDeployerKubeconfig = Effect.fnUntraced(
  function* resolveDeployerKubeconfig(workDir: string) {
    const configured = process.env["KUBECONFIG"]?.split(path.delimiter)[0];
    if (configured) {
      return path.resolve(configured);
    }
    const host = process.env["KUBERNETES_SERVICE_HOST"];
    const port = process.env["KUBERNETES_SERVICE_PORT"];
    const tokenFile = path.join(serviceAccount, "token");
    const fs = yield* FileSystem;
    if (!host || !port || !(yield* fs.exists(tokenFile))) {
      return yield* new KubeconfigError({
        message:
          "Set KUBECONFIG or run with a mounted Kubernetes ServiceAccount",
      });
    }
    const address =
      host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const kubeconfig = path.join(workDir, "kubeconfig.json");
    yield* fs.writeFileString(
      kubeconfig,
      yield* encodeKubeconfig({
        apiVersion: "v1",
        clusters: [
          {
            cluster: {
              "certificate-authority": path.join(serviceAccount, "ca.crt"),
              server: `https://${address}:${port}`,
            },
            name: "in-cluster",
          },
        ],
        contexts: [
          {
            context: { cluster: "in-cluster", user: "deployer" },
            name: "in-cluster",
          },
        ],
        "current-context": "in-cluster",
        kind: "Config",
        users: [{ name: "deployer", user: { tokenFile } }],
      }),
      { mode: 0o600 }
    );
    return kubeconfig;
  }
);

export interface ReconcileOptions {
  readonly manifests: readonly KubeObject[];
  readonly kubeconfig: string;
  readonly stateDir: string;
  readonly stage?: string;
}

export const reconcileManifests = ({
  kubeconfig,
  manifests,
  stage = "regular",
  stateDir,
}: ReconcileOptions) => {
  const cluster = Kubernetes.KubeConfig({ path: kubeconfig });
  const stack = Alchemy.Stack(
    "homelab-deployer",
    { providers: Kubernetes.providers(), state: Alchemy.localState() },
    Effect.forEach(
      manifests,
      (manifest) =>
        Kubernetes.Manifest(objectId(manifest), { cluster, manifest }),
      { discard: true }
    ).pipe(RemovalPolicy.retain())
  );
  return Effect.gen(function* reconcile() {
    const plan = yield* Alchemist.plan({ operation: "deploy", stack, stage });
    yield* Alchemist.apply(plan).pipe(Effect.asVoid);
  }).pipe(
    Effect.provide(
      Alchemist.layer().pipe(
        Layer.provide(
          Layer.succeed(AlchemyContext, {
            adopt: false,
            dev: false,
            dotAlchemy: path.resolve(stateDir),
          })
        )
      )
    ),
    Effect.scoped
  );
};
