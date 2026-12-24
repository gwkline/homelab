import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { expectSuccess, Process } from "@homelab/process";
import { Effect, Schema } from "effect";
import { parse, parseAllDocuments } from "yaml";

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

const KubeObject = Schema.StructWithRest(
  Schema.Struct({
    apiVersion: Schema.String,
    kind: Schema.String,
    metadata: Schema.StructWithRest(
      Schema.Struct({
        name: Schema.String,
        namespace: Schema.optionalKey(Schema.String),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)]
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type KubeObject = typeof KubeObject.Type;

const decodeObjects = Schema.decodeUnknownEffect(Schema.Array(KubeObject));

export const parseObjects = (yaml: string) =>
  decodeObjects(
    parseAllDocuments(yaml)
      .map((document): unknown => document.toJS())
      .filter((value) => value !== null)
  );

// npm runs a workspace script from the workspace; INIT_CWD is where the person
// ran npm, which is what a relative path of theirs means.
export const fromCaller = (path: string, initCwd: string) =>
  nodePath.resolve(initCwd, path);

export const readText = (path: string) =>
  readFileSync(`${repoRoot}${path}`, "utf-8");

export const readValues = (path: string): Record<string, unknown> =>
  parse(readText(path));

export const manifestFile = (path: string) => parseObjects(readText(path));

// The bases stay the single source of truth: the stack applies exactly what
// `kubectl apply -k` would.
export const kustomize = (base: string) =>
  Effect.gen(function* kustomizeBase() {
    const process = yield* Process;
    const result = yield* process
      .run({ args: ["kustomize", base], command: "kubectl", cwd: repoRoot })
      .pipe(Effect.flatMap(expectSuccess));
    return yield* parseObjects(result.stdout);
  });

// Namespaces and CRDs must exist before anything that lives in or is one.
const isFoundation = ({ kind }: KubeObject) =>
  kind === "Namespace" || kind === "CustomResourceDefinition";

export const foundations = (objects: readonly KubeObject[]) => ({
  first: objects.filter(isFoundation),
  rest: objects.filter((object) => !isFoundation(object)),
});

// Actions persist their input, so a CRD bundle is recorded by digest.
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const objectId = ({ kind, metadata }: KubeObject) =>
  [kind, metadata.namespace, metadata.name]
    .filter(Boolean)
    .join("-")
    .replaceAll(/[^a-zA-Z0-9.-]/gu, "-");
