import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { assert } from "vitest";
import { parseAllDocuments } from "yaml";

const root = new URL("../../../", import.meta.url);
export const fixtureLayer = Layer.provideMerge(ProcessLive, NodeServices.layer);
export const record = Schema.Record(Schema.String, Schema.Unknown);
const strings = Schema.Record(Schema.String, Schema.String);
const named = { name: Schema.String };
const resource = Schema.StructWithRest(
  Schema.Struct({
    apiVersion: Schema.String,
    kind: Schema.String,
    metadata: Schema.Struct({
      ...named,
      annotations: Schema.optionalKey(strings),
      labels: Schema.optionalKey(strings),
      namespace: Schema.optionalKey(Schema.String),
    }),
    spec: Schema.optionalKey(record),
  }),
  [record]
);

export type Resource = typeof resource.Type;

const decode = (text: string) => {
  const documents = parseAllDocuments(text);
  for (const document of documents) {
    assert.deepEqual(document.errors, []);
  }
  return Schema.decodeUnknownEffect(Schema.Array(resource))(
    documents.map((document) => document.toJS())
  );
};

export const render = Effect.fnUntraced(function* render(target: string) {
  const process = yield* Process;
  const result = yield* process.run({
    args: ["kustomize", target],
    command: "kubectl",
    cwd: fileURLToPath(root),
    env: { KUBECONFIG: "/dev/null" },
  });
  assert.equal(result.exitCode, 0, `kustomize ${target}: ${result.stderr}`);
  return yield* decode(result.stdout);
});

export const readManifest = Effect.fnUntraced(function* readManifest(
  path: string
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(fileURLToPath(new URL(path, root)));
  return yield* decode(text);
});

export const exactlyOne = <A>(values: readonly A[]): A => {
  assert.lengthOf(values, 1);
  const [value] = values;
  assert.isDefined(value);
  return value;
};

const fields = <F extends Schema.Struct.Fields>(shape: F) =>
  Schema.StructWithRest(Schema.Struct(shape), [record]);

const mount = fields({ ...named, mountPath: Schema.String });
const container = fields({
  ...named,
  image: Schema.String,
  env: Schema.optionalKey(
    Schema.Array(
      fields({
        ...named,
        valueFrom: Schema.optionalKey(
          fields({ secretKeyRef: Schema.optionalKey(record) })
        ),
      })
    )
  ),
  ports: Schema.optionalKey(Schema.NonEmptyArray(record)),
  volumeMounts: Schema.optionalKey(Schema.Array(mount)),
});
export const deployment = Schema.decodeUnknownSync(
  fields({
    template: fields({
      metadata: fields({ labels: strings }),
      spec: fields({
        containers: Schema.Array(container),
        initContainers: Schema.optionalKey(Schema.Array(container)),
        volumes: Schema.Array(fields(named)),
      }),
    }),
  })
);
export const dataOf = Schema.decodeUnknownSync(strings);
export const asRecord = Schema.decodeUnknownSync(record);
