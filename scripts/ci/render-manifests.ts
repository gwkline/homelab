import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Result, Schema } from "effect";
import { Document, isScalar, parseAllDocuments, visit } from "yaml";
import type { Scalar } from "yaml";

import { manifests as chatModel } from "../../deploy/chat-model/manifests.ts";
import { manifests as cliproxyapi } from "../../deploy/cliproxyapi/manifests.ts";
import { manifests as consoleManifests } from "../../deploy/console/manifests.ts";
import { manifests as coredns } from "../../deploy/coredns/manifests.ts";
import { manifests as deployer } from "../../deploy/deployer/manifests.ts";
import { manifests as emailClassifier } from "../../deploy/email-classifier/manifests.ts";
import { manifests as emailTriage } from "../../deploy/email-triage/manifests.ts";
import { manifests as executor } from "../../deploy/executor/manifests.ts";
import { manifests as githubRunners } from "../../deploy/github-runners/manifests.ts";
import { manifests as githubTokens } from "../../deploy/github-tokens/manifests.ts";
import { manifests as hermes } from "../../deploy/hermes/manifests.ts";
import { manifests as imagePolicy } from "../../deploy/image-policy/manifests.ts";
import { manifests as knowledge } from "../../deploy/knowledge/manifests.ts";
import { manifests as kured } from "../../deploy/kured/manifests.ts";
import { manifests as loki } from "../../deploy/loki/manifests.ts";
import { manifests as longhorn } from "../../deploy/longhorn/manifests.ts";
import { manifests as namespaces } from "../../deploy/namespaces/manifests.ts";
import { manifests as nasBackup } from "../../deploy/nas-backup/manifests.ts";
import { manifests as operatorPolicies } from "../../deploy/operator-policies/manifests.ts";
import { manifests as panelStorage } from "../../deploy/panel-storage/manifests.ts";
import { manifests as personalKnowledge } from "../../deploy/personal-knowledge/manifests.ts";
import { manifests as photos } from "../../deploy/photos/manifests.ts";
import {
  canaryNodeImage,
  canaryNodeTag,
  manifests as policies,
} from "../../deploy/policies/manifests.ts";
import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import { manifests as retainedSecrets } from "../../deploy/retained-secrets/manifests.ts";
import { manifests as t3codeDesktop } from "../../deploy/t3code-desktop/manifests.ts";
import { manifests as t3code } from "../../deploy/t3code/manifests.ts";
import {
  consoleIngressProxyLabels,
  ingressProxyGroup,
  manifests as tailscale,
  proxyClassAnnotation,
  proxyGroupAnnotation,
} from "../../deploy/tailscale/manifests.ts";
import { manifests as victoriaMetrics } from "../../deploy/victoriametrics/manifests.ts";
import { manifests as workDockerVm } from "../../deploy/work-docker-vm/manifests.ts";
import { manifests as workSsdHeadroom } from "../../deploy/work-ssd-headroom/manifests.ts";
import { manifests as workT3codeDesktop } from "../../deploy/work-t3code-desktop/manifests.ts";
import { manifests as workT3code } from "../../deploy/work-t3code/manifests.ts";
import { manifests as writeLikeGavin } from "../../deploy/write-like-gavin/manifests.ts";
import { isMain, setExitCode } from "./gate-cli.ts";
import { ManifestDocuments } from "./manifest-schema.ts";
import type { ManifestBundle } from "./manifest-schema.ts";

export const bases = {
  "chat-model": chatModel,
  cliproxyapi,
  console: consoleManifests,
  coredns,
  deployer,
  "email-classifier": emailClassifier,
  "email-triage": emailTriage,
  executor,
  "github-runners": githubRunners,
  "github-tokens": githubTokens,
  hermes,
  "image-policy": imagePolicy,
  knowledge,
  kured,
  loki,
  longhorn,
  namespaces,
  "nas-backup": nasBackup,
  "operator-policies": operatorPolicies,
  "panel-storage": panelStorage,
  "personal-knowledge": personalKnowledge,
  photos,
  policies,
  postgres,
  "retained-secrets": retainedSecrets,
  t3code,
  "t3code-desktop": t3codeDesktop,
  tailscale,
  victoriametrics: victoriaMetrics,
  "work-docker-vm": workDockerVm,
  "work-ssd-headroom": workSsdHeadroom,
  "work-t3code": workT3code,
  "work-t3code-desktop": workT3codeDesktop,
  "write-like-gavin": writeLikeGavin,
} satisfies Readonly<Record<string, ManifestBundle>>;

const postgresPassthrough = [
  "cluster-image-catalog.yaml",
  "databases.yaml",
  "kustomization.yaml",
  "netpol.yaml",
  "owner-secrets.yaml",
  "pitr-secrets.yaml",
];

const policyImageTags = new Map([[canaryNodeImage, canaryNodeTag]]);

const decodeDocuments = Schema.decodeUnknownEffect(ManifestDocuments, {
  onExcessProperty: "error",
});

// Kubernetes reads YAML 1.1 scalars, including octal file modes.
const yamlOptions = { version: "1.1" } as const;

const visitImageTags = (
  doc: Document,
  imageTags: ReadonlyMap<string, string>,
  onImageTag: (image: Scalar, tag: string) => void
) => {
  visit(doc, {
    Pair: (_, { key, value }) => {
      if (
        isScalar(key) &&
        key.value === "image" &&
        isScalar(value) &&
        typeof value.value === "string"
      ) {
        const tag = imageTags.get(value.value);
        if (tag) {
          onImageTag(value, ` ${tag}`);
        }
      }
    },
  });
};

const parseYaml = (source: string, imageTags?: ReadonlyMap<string, string>) => {
  let tagsInSync = true;
  const manifests = parseAllDocuments(source, yamlOptions).map(
    (doc): unknown => {
      if (doc.errors.length > 0) {
        throw new Error(doc.errors.map((error) => error.message).join("; "));
      }
      if (imageTags) {
        visitImageTags(doc, imageTags, (image, tag) => {
          tagsInSync &&= image.comment === tag;
        });
      }
      return doc.toJSON();
    }
  );
  return { manifests, tagsInSync };
};

const stringifyManifest = (
  manifest: unknown,
  imageTags?: ReadonlyMap<string, string>
) => {
  const doc = new Document(manifest, {
    ...yamlOptions,
    aliasDuplicateObjects: false,
  });
  if (imageTags) {
    visitImageTags(doc, imageTags, (image, tag) => {
      image.comment = tag;
    });
  }
  return doc.toString();
};

const coreRouteFiles = {
  console: consoleManifests["service.yaml"],
  "email-classifier": emailClassifier["ingress.yaml"],
  executor: executor["ingress.yaml"],
  knowledge: knowledge["ingress-knowledge.yaml"],
  t3code: t3code["service.yaml"],
  "work-t3code": workT3code["service.yaml"],
};

type CoreRoute = keyof typeof coreRouteFiles;
type IngressProfile = "standalone" | "ha";

class RouteRenderError extends Data.TaggedError("RouteRenderError")<{
  readonly message: string;
}> {}

const isCoreRoute = (value: string): value is CoreRoute =>
  Object.hasOwn(coreRouteFiles, value);

const decodeKustomizationLabels = Schema.decodeUnknownEffect(
  Schema.Struct({
    labels: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ pairs: Schema.Record(Schema.String, Schema.String) })
      )
    ),
  })
);

const readKustomizationLabels = Effect.fnUntraced(
  function* readKustomizationLabels(directory: string) {
    const fs = yield* FileSystem.FileSystem;
    const source = yield* fs.readFileString(
      path.join(
        import.meta.dirname,
        "../../deploy",
        directory,
        "kustomization.yaml"
      )
    );
    const { manifests } = yield* Effect.try({
      catch: () =>
        new RouteRenderError({
          message: `invalid Kustomization YAML: ${directory}`,
        }),
      try: () => parseYaml(source),
    });
    const { labels } = yield* decodeKustomizationLabels(manifests[0]);
    return Object.fromEntries(
      (labels ?? []).flatMap(({ pairs }) => Object.entries(pairs))
    );
  }
);

export const renderCoreRoute = Effect.fnUntraced(function* renderCoreRoute(
  profile: IngressProfile,
  route: CoreRoute
) {
  const ingress = coreRouteFiles[route].find((doc) => doc.kind === "Ingress");
  if (!ingress) {
    return yield* new RouteRenderError({
      message: `${route}: core Ingress is missing`,
    });
  }
  const currentAnnotations: Readonly<Record<string, string>> =
    ingress.metadata.annotations ?? {};
  const { [proxyClassAnnotation]: proxyClass, ...annotations } =
    currentAnnotations;
  if (!proxyClass) {
    return yield* new RouteRenderError({
      message: `${route}: standalone ProxyClass is missing`,
    });
  }
  if (Object.hasOwn(annotations, proxyGroupAnnotation)) {
    return yield* new RouteRenderError({
      message: `${route}: standalone Ingress also selects a ProxyGroup`,
    });
  }
  const routeIngress =
    profile === "standalone"
      ? ingress
      : {
          ...ingress,
          metadata: {
            ...ingress.metadata,
            annotations: {
              ...annotations,
              [proxyGroupAnnotation]: ingressProxyGroup,
            },
          },
        };
  const documents: Extract<
    (typeof ManifestDocuments.Type)[number],
    { readonly kind: "Ingress" | "NetworkPolicy" }
  >[] = [routeIngress];
  if (route === "console") {
    const policy = consoleManifests["networkpolicy.yaml"].find(
      (doc) => doc.metadata.name === "allow-tailscale-to-console"
    );
    if (!policy || !("ingress" in policy.spec)) {
      return yield* new RouteRenderError({
        message: "console: Tailscale NetworkPolicy is missing",
      });
    }
    documents.unshift(
      profile === "standalone"
        ? policy
        : {
            ...policy,
            spec: {
              ...policy.spec,
              ingress: policy.spec.ingress.map((rule) => ({
                ...rule,
                from: rule.from.map((peer) => ({
                  ...peer,
                  podSelector: {
                    matchLabels: consoleIngressProxyLabels(profile),
                  },
                })),
              })),
            },
          }
    );
  }
  const sharedLabels = yield* readKustomizationLabels("components/labels");
  const baseLabels = yield* readKustomizationLabels(path.join(route, "base"));
  const decoded = yield* decodeDocuments(
    documents.map((doc) => ({
      ...doc,
      metadata: {
        ...doc.metadata,
        labels: { ...doc.metadata.labels, ...sharedLabels, ...baseLabels },
      },
    }))
  );
  return decoded.map((doc) => stringifyManifest(doc)).join("---\n");
});

export const renderBase = Effect.fnUntraced(function* renderBase(
  root: string,
  base: string,
  bundle: ManifestBundle,
  mode: "check" | "write",
  passthrough: readonly string[] = [],
  imageTags?: ReadonlyMap<string, string>
) {
  const fs = yield* FileSystem.FileSystem;
  const relativeDir = path.join("deploy", base, "base");
  const dir = path.join(root, relativeDir);
  if (mode === "write") {
    yield* fs.makeDirectory(dir, { recursive: true });
  }
  const actual = new Set(
    (yield* fs.readDirectory(dir)).filter((file) => file.endsWith(".yaml"))
  );
  const problems: string[] = [];
  for (const [file, manifests] of Object.entries(bundle)) {
    const relativeFile = path.join(relativeDir, file);
    const target = path.join(root, relativeFile);
    const decoded = yield* Effect.result(decodeDocuments(manifests));
    if (Result.isFailure(decoded)) {
      problems.push(
        `${relativeFile}: invalid builder manifest: ${decoded.failure.message}`
      );
      continue;
    }
    const expected = decoded.success;
    let problem: string;
    if (actual.has(file)) {
      const source = yield* fs.readFileString(target);
      const parsed = yield* Effect.result(
        Effect.try({
          catch: String,
          try: () => parseYaml(source, imageTags),
        })
      );
      if (
        Result.isSuccess(parsed) &&
        isDeepStrictEqual(parsed.success.manifests, expected)
      ) {
        if (parsed.success.tagsInSync) {
          continue;
        }
        problem = "image tag comment drift";
      } else {
        problem = Result.isFailure(parsed)
          ? `invalid YAML: ${parsed.failure}`
          : "manifest drift";
      }
    } else {
      problem = "missing YAML file";
    }
    if (mode === "write") {
      yield* fs.writeFileString(
        target,
        expected.map((doc) => stringifyManifest(doc, imageTags)).join("---\n")
      );
    } else {
      problems.push(`${relativeFile}: ${problem}`);
    }
  }
  for (const file of [...actual].toSorted()) {
    if (!(Object.hasOwn(bundle, file) || passthrough.includes(file))) {
      problems.push(`${path.join(relativeDir, file)}: unexpected YAML file`);
    }
  }
  return problems;
});

export const renderManifests = Effect.fnUntraced(function* renderManifests(
  root: string,
  mode: "check" | "write"
) {
  const problems: string[] = [];
  for (const [base, bundle] of Object.entries(bases)) {
    problems.push(
      ...(yield* renderBase(
        root,
        base,
        bundle,
        mode,
        base === "postgres" ? postgresPassthrough : [],
        base === "policies" ? policyImageTags : undefined
      ))
    );
  }
  return problems;
});

const main = Effect.gen(function* main() {
  const [flag, ...rest] = process.argv.slice(2);
  const [profile, route] = rest;
  if (
    flag === "--profile" &&
    rest.length === 2 &&
    (profile === "standalone" || profile === "ha") &&
    route !== undefined &&
    isCoreRoute(route)
  ) {
    return yield* Console.log(
      (yield* renderCoreRoute(profile, route)).trimEnd()
    );
  }
  if ((flag !== "--check" && flag !== "--write") || rest.length > 0) {
    yield* Console.error(
      "Usage: node scripts/ci/render-manifests.ts --check | --write | --profile (standalone|ha) <core-app>"
    );
    return yield* setExitCode(1);
  }
  const problems = yield* renderManifests(
    path.join(import.meta.dirname, "../.."),
    flag === "--check" ? "check" : "write"
  );
  if (problems.length > 0) {
    for (const problem of problems) {
      yield* Console.error(problem);
    }
    return yield* setExitCode(1);
  }
  yield* Console.log(
    `render-manifests: ${Object.keys(bases).length} bases in sync`
  );
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    main.pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Console.error(`render-manifests: ${error.message}`).pipe(
            Effect.andThen(setExitCode(1))
          ),
        onSuccess: Effect.succeed,
      }),
      Effect.provide(NodeServices.layer)
    )
  );
}
