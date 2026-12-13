import { Effect, Schema } from "effect";
import { parseAllDocuments, stringify } from "yaml";

import type { ImagePolicyError } from "./errors.ts";
import { imagePolicyError } from "./errors.ts";
import type { MutatingWebhookConfiguration as Configuration } from "./schema.ts";
import {
  MutatingWebhookConfigurationSchema,
  WorkloadConfigurationProbeSchema,
} from "./schema.ts";

// Every external shape crosses the boundary here: YAML from Helm on stdin,
// JSON from kubectl, and the serializers back out. Keeping the parsers in one
// file is what makes it possible to audit that no raw parse reaches the rest
// of the tool.
export const decodeProbe = Schema.decodeUnknownResult(
  WorkloadConfigurationProbeSchema
);

export const decodeConfiguration = (
  value: unknown
): Effect.Effect<Configuration, ImagePolicyError> =>
  Schema.decodeUnknownEffect(MutatingWebhookConfigurationSchema)(value).pipe(
    Effect.mapError(() =>
      imagePolicyError(
        "document",
        "The image webhook configuration did not match the API contract"
      )
    )
  );

export const decodeConfigurationJson = (
  text: string
): Effect.Effect<Configuration, ImagePolicyError> =>
  Schema.decodeEffect(
    Schema.fromJsonString(MutatingWebhookConfigurationSchema)
  )(text).pipe(
    Effect.mapError(() =>
      imagePolicyError(
        "document",
        "kubectl returned a webhook configuration that did not match the API contract"
      )
    )
  );

export const encodeJson = (
  value: unknown
): Effect.Effect<string, ImagePolicyError> =>
  Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(value).pipe(
    Effect.mapError(() =>
      imagePolicyError("document", "Could not serialize the JSON patch")
    )
  );

export const decodeYamlDocuments = (
  text: string
): Effect.Effect<readonly unknown[], ImagePolicyError> => {
  const documents = parseAllDocuments(text);
  const invalid = documents.some((document) => document.errors.length > 0);
  return invalid
    ? Effect.fail(
        imagePolicyError("yaml", "The rendered manifests are not valid YAML")
      )
    : Effect.succeed(documents.map((document) => document.toJS()));
};

// PyYAML separated documents with `---`; Helm still expects that separator,
// so only the first document goes out without one.
export const encodeYamlDocuments = (documents: readonly unknown[]): string =>
  documents
    .map(
      (document, index) => `${index === 0 ? "" : "---\n"}${stringify(document)}`
    )
    .join("");
