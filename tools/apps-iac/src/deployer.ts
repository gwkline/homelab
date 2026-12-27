import { request } from "node:https";
import path from "node:path";

import * as Kubernetes from "@alchemy.run/kubernetes";
import {
  connectCluster,
  readObject,
  resolveKindSpec,
} from "@alchemy.run/kubernetes/Client";
import {
  buildKubernetesObjectPathWithSpec,
  toKubernetesObjectRef,
} from "@alchemy.run/kubernetes/Objects";
import { postgresState } from "@alchemy.run/sql/PostgresState";
import { NodeServices } from "@effect/platform-node";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Data, Effect, Layer, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";
import type { Redacted } from "effect/Redacted";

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
    const workT3code: KubeObject[] = [];
    for (const [base, kinds] of Object.entries(deployerTargets)) {
      let batch = regular;
      if (base === "deploy/t3code-desktop/base") {
        batch = desktop;
      } else if (base === "deploy/work-t3code/base") {
        batch = workT3code;
      }
      batch.push(
        ...(yield* kustomize(base, cwd)).filter(({ kind }) =>
          kinds.includes(kind)
        )
      );
    }
    return { desktop, regular, workT3code };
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
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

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
      yield* encodeJson({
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
  readonly onlyLegacy?: boolean;
  readonly postgresStateUrl?: Redacted<string>;
  readonly stateDir: string;
  readonly stage?: string;
}

const legacyManager = "deployer";
const ManagedFields = Schema.Struct({
  metadata: Schema.Struct({
    managedFields: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ manager: Schema.optionalKey(Schema.String) })
      )
    ),
  }),
});

const RetirementError = Data.TaggedError("RetirementError")<{
  readonly message: string;
}>;

const hasLegacyOwner = Effect.fnUntraced(function* hasLegacyOwner(
  transport: Kubernetes.ClusterTransport,
  manifest: KubeObject
) {
  const live = yield* readObject({
    object: toKubernetesObjectRef(manifest),
    transport,
  });
  const { metadata } = yield* Schema.decodeUnknownEffect(ManagedFields)(live);
  return (
    metadata.managedFields?.some(({ manager }) => manager === legacyManager) ??
    false
  );
});

const retireLegacyOwner = Effect.fnUntraced(function* retireLegacyOwner(
  transport: Kubernetes.ClusterTransport,
  manifest: KubeObject
) {
  if (!(yield* hasLegacyOwner(transport, manifest))) {
    return;
  }
  const object = toKubernetesObjectRef(manifest);
  const spec = yield* resolveKindSpec({ input: object, transport });
  const url = new URL(
    buildKubernetesObjectPathWithSpec(object, spec),
    transport.endpoint
  );
  url.search = `fieldManager=${legacyManager}&force=true`;
  const {
    apiVersion,
    kind,
    metadata: { name, namespace },
  } = manifest;
  const body = yield* encodeJson({
    apiVersion,
    kind,
    metadata: { name, ...(namespace ? { namespace } : {}) },
  });
  const headers = yield* transport.headers.pipe(Effect.timeout("10 seconds"));
  const ca = transport.certificateAuthorityData;
  return yield* Effect.callback<
    undefined,
    InstanceType<typeof RetirementError>
  >((resume, signal) => {
    const fail = (reason: string) =>
      resume(
        Effect.fail(
          new RetirementError({
            message: `Cannot retire ${legacyManager} ownership of ${objectId(manifest)}: ${reason}`,
          })
        )
      );
    const patch = request(
      url,
      {
        ...(ca === undefined ? {} : { ca: Buffer.from(ca, "base64") }),
        ...(transport.clientCert
          ? {
              cert: transport.clientCert.certificate,
              key: transport.clientCert.key,
            }
          : {}),
        headers: {
          ...headers,
          "Content-Length": Buffer.byteLength(body),
          "Content-Type": "application/apply-patch+yaml",
        },
        method: "PATCH",
        ...(transport.insecureSkipTlsVerify
          ? { rejectUnauthorized: false }
          : {}),
        signal,
      },
      (response) => {
        response.on("error", (error) => fail(error.message));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          if (status >= 200 && status < 300) {
            resume(Effect.undefined);
          } else {
            fail(`HTTP ${status}`);
          }
        });
        response.resume();
      }
    );
    patch.on("error", (error) => fail(error.message));
    patch.end(body);
  }).pipe(Effect.timeout("10 seconds"));
});

export const reconcileManifests = ({
  kubeconfig,
  manifests,
  onlyLegacy = false,
  postgresStateUrl,
  stage = "regular",
  stateDir,
}: ReconcileOptions) => {
  const cluster = Kubernetes.KubeConfig({ path: kubeconfig });
  return Effect.gen(function* reconcile() {
    const transport =
      manifests.length > 0 ? yield* connectCluster(cluster) : undefined;
    const desired =
      onlyLegacy && transport
        ? yield* Effect.filter(manifests, (manifest) =>
            hasLegacyOwner(transport, manifest)
          )
        : manifests;
    if (onlyLegacy && desired.length === 0) {
      return;
    }
    const stack = Alchemy.Stack(
      "homelab-deployer",
      {
        providers: Kubernetes.providers(),
        state: postgresStateUrl
          ? postgresState({ url: postgresStateUrl })
          : Alchemy.localState(),
      },
      Effect.forEach(
        desired,
        (manifest) =>
          Kubernetes.Manifest(objectId(manifest), { cluster, manifest }),
        { discard: true }
      ).pipe(RemovalPolicy.retain())
    );
    const plan = yield* Alchemist.plan({ operation: "deploy", stack, stage });
    yield* Alchemist.apply(plan).pipe(Effect.asVoid);
    if (transport) {
      yield* Effect.forEach(
        desired,
        (manifest) => retireLegacyOwner(transport, manifest),
        { discard: true }
      );
    }
  }).pipe(
    Effect.provide(
      Layer.merge(
        Kubernetes.KubeConfigAdapter.pipe(Layer.provide(NodeServices.layer)),
        Alchemist.layer().pipe(
          Layer.provide(
            Layer.succeed(AlchemyContext, {
              adopt: false,
              dev: false,
              dotAlchemy: path.resolve(stateDir),
            })
          )
        )
      )
    ),
    Effect.scoped
  );
};
