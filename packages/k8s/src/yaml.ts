// The "show this object" affordance: one API object rendered as the YAML a
// user pastes into an issue. Managed fields are bookkeeping no reader
// wants, and Secret data must never leave the cluster through this path,
// so both are removed before a single line of YAML is written.
import type { FileSystem } from "effect";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { stringify } from "yaml";

import { apiRequest, connect, resolveEndpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";
// The registry is filled by each kind module's side effect. This module is
// the console's "any object" entry point, so it loads all fifteen itself:
// a kind the watch serves must never be reported here as unknown because a
// caller happened not to import its file.
import "./kinds/cronjob.ts";
import "./kinds/daemonset.ts";
import "./kinds/deployment.ts";
import "./kinds/event.ts";
import "./kinds/ingress.ts";
import "./kinds/job.ts";
import "./kinds/namespace.ts";
import "./kinds/networkpolicy.ts";
import "./kinds/node.ts";
import "./kinds/pod.ts";
import "./kinds/pv.ts";
import "./kinds/pvc.ts";
import "./kinds/replicaset.ts";
import "./kinds/service.ts";
import "./kinds/statefulset.ts";
import { kindFor } from "./registry.ts";
import type { KindSpec } from "./registry.ts";

// A reference the detail page already holds: the registry's kind name
// (`pods`, `deployments`, ...), the object's name, and the namespace for
// a namespaced kind. The kind name is the registry key, so an unknown
// kind is a configuration mistake the caller learns about immediately.
export interface ObjectRef {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

const ObjectMetadataJson = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    namespace: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);

// Only the fields every object has are modelled; everything else passes
// through untouched, because the page shows the object the API sent, not
// a projection that silently dropped fields the user needs.
const ObjectJson = Schema.StructWithRest(
  Schema.Struct({
    apiVersion: Schema.String,
    kind: Schema.String,
    metadata: ObjectMetadataJson,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);

type ApiObject = typeof ObjectJson.Type;

const SECRET_KIND = "Secret";
const SECRET_FIELDS = ["data", "stringData"];

const copyWithout = (
  record: Readonly<Record<string, unknown>>,
  removed: readonly string[]
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(record).filter(([key]) => !removed.includes(key))
  );

// The strip list is part of rendering, not of one caller: every path that
// produces YAML runs it, so a fixture and a live read cannot disagree.
// `data` is stripped only for a Secret: a ConfigMap's data is the object.
const yamlFor = (object: ApiObject): string => {
  const metadata = copyWithout(object.metadata, ["managedFields"]);
  const stripped = { ...object, metadata };
  const withoutSecrets =
    object.kind === SECRET_KIND
      ? copyWithout(stripped, SECRET_FIELDS)
      : stripped;
  return stringify(withoutSecrets);
};

// A caller that already holds the wire object (a fixture, a test, a
// list item) gets the same decode and strip as a live read.
export const renderObjectYaml = (
  object: unknown
): Effect.Effect<string, KubernetesError> =>
  Schema.decodeUnknownEffect(ObjectJson)(object).pipe(
    Effect.map(yamlFor),
    Effect.mapError(() =>
      kubernetesError("decode", "an object did not match the API contract")
    )
  );

// The registered kinds that live at the cluster root rather than under a
// namespace. The registry names them, so this list cannot drift into a
// path for a kind that is not served.
const CLUSTER_SCOPED_KINDS = new Set([
  "namespaces",
  "nodes",
  "persistentvolumes",
]);

// A collection path is `/api/v1/pods` or `/apis/apps/v1/deployments`;
// one object is that path with its last segment moved behind a name, and
// a namespaced kind gains `/namespaces/<ns>` before the resource segment.
const singleObjectPath = (
  spec: KindSpec<unknown>,
  ref: ObjectRef
): Effect.Effect<string, KubernetesError> => {
  if (CLUSTER_SCOPED_KINDS.has(spec.name)) {
    return Effect.succeed(`${spec.path}/${encodeURIComponent(ref.name)}`);
  }
  if (ref.namespace === undefined || ref.namespace === "") {
    return Effect.fail(
      kubernetesError(
        "config",
        `the ${spec.name} kind is namespaced; a namespace is required`
      )
    );
  }
  const cut = spec.path.lastIndexOf("/");
  const collection = spec.path.slice(cut + 1);
  return Effect.succeed(
    `${spec.path.slice(0, cut)}/namespaces/${encodeURIComponent(ref.namespace)}/${collection}/${encodeURIComponent(ref.name)}`
  );
};

const REQUEST_TIMEOUT = "10 seconds";

// A refusal is the answer, never an empty object: a 403 the page renders
// as YAML would show the user an object they are not allowed to read.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      kubernetesError(
        "list",
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

// The one live read: resolve the kind's path, authenticate through the
// shared endpoint, decode the answer at the boundary, then render it.
export const objectYaml = (
  ref: ObjectRef
): Effect.Effect<
  string,
  KubernetesError,
  HttpClient.HttpClient | FileSystem.FileSystem
> =>
  // Scoped, so a refused answer's unread body is aborted with it.
  Effect.gen(function* () {
    const spec = kindFor(ref.kind);
    if (spec === null) {
      return yield* kubernetesError("config", `unknown kind ${ref.kind}`);
    }
    const path = yield* singleObjectPath(spec, ref);
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint.pipe(
      Effect.mapError(() =>
        kubernetesError("config", "cannot resolve the API server endpoint")
      )
    );
    const connected = yield* connect(endpoint);
    const response = yield* HttpClient.withScope(client)
      .execute(apiRequest(connected, path))
      .pipe(
        Effect.mapError(() =>
          kubernetesError("list", `cannot reach the API server reading ${path}`)
        ),
        Effect.timeoutOption(REQUEST_TIMEOUT),
        Effect.flatMap((result) =>
          result._tag === "None"
            ? Effect.fail(kubernetesError("list", `timed out reading ${path}`))
            : Effect.succeed(result.value)
        ),
        Effect.flatMap((answer) => checkedStatus(answer, path))
      );
    const object = yield* HttpClientResponse.schemaBodyJson(ObjectJson)(
      response
    ).pipe(
      Effect.mapError(() =>
        kubernetesError("decode", `malformed object at ${path}`)
      )
    );
    return yamlFor(object);
  }).pipe(Effect.scoped);
