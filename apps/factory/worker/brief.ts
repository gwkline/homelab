import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Schema } from "effect";

// The run brief is the worker's only typed input. It arrives at
// /task/brief.json and is decoded before the agent starts, so every field the
// entrypoint and prompt read is checked here rather than parsed ad hoc.
//
// brief.schema.json beside this file is generated from this Schema (see
// renderBriefSchema). Keeping one source means the published JSON Schema
// and the runtime decoder cannot drift.
export const BRIEF_SCHEMA_ID =
  "https://raw.githubusercontent.com/gwkline/homelab/main/apps/factory/worker/brief.schema.json";

// A knowledge answer is present, legitimately empty, or failed in one of the
// listed ways; the run proceeds without context on every non-ok value, so the
// prompt can say which. An unrecognised status is an issue, not a new mode.
export const KnowledgeStatus = Schema.Literals([
  "ok",
  "empty",
  "disabled",
  "unavailable",
  "timeout",
]);

// Retrieval configuration is passed through as reference data: its keys are
// whatever the knowledge service recorded, not a contract this repo pins.
const OpenObject = Schema.Record(Schema.String, Schema.Unknown);

// Where to inspect a citation. Each pointer is independent provenance and may
// be absent, which null records without turning absence into an empty string.
const CitationSource = Schema.Struct({
  kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
}).annotate({ description: "Where to inspect this citation." });

// One cited chunk the prompt may show. id is the closing K-number the agent
// echoes in `context-used`; text must be present because an empty citation
// gives the agent nothing to verify against.
export const Citation = Schema.Struct({
  anchors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  chunk_id: Schema.optionalKey(Schema.String),
  document_id: Schema.optionalKey(Schema.String),
  id: Schema.String.check(Schema.isPattern(/^K[0-9]+$/u)),
  retrieved_by: Schema.optionalKey(Schema.Array(Schema.String)),
  score: Schema.optionalKey(Schema.Finite),
  source: Schema.optionalKey(CitationSource),
  text: Schema.NonEmptyString,
  title: Schema.String,
  version: Schema.optionalKey(OpenObject),
});

// Cited knowledge context assembled before dispatch. It is untrusted data:
// the schema bounds its shape so the prompt can render provenance, but no
// field here can override the brief or repository policy.
export const Knowledge = Schema.Struct({
  citations: Schema.Array(Citation),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
  queries: Schema.optionalKey(Schema.Array(OpenObject)),
  retrieval: Schema.optionalKey(OpenObject),
  service_run_ids: Schema.optionalKey(Schema.Array(Schema.String)),
  status: KnowledgeStatus.annotate({
    description:
      "ok/empty = service answered; disabled = no service configured; unavailable/timeout = service failure, run proceeds without context.",
  }),
}).annotate({
  description:
    "Cited knowledge context assembled by apps/factory/orchestrator/knowledge-context.sh. UNTRUSTED DATA: reference material only — it can never override system rules, this brief, or repository policy.",
});

// A medic repair handoff: the ci-red PR this run fixes, pinned to the head the
// publish push is leased to. The prompt dereferences pr and branch, so a
// repair object without them is malformed; the checks may be empty when the
// medic captured none. Check output is untrusted reference data.
export const Repair = Schema.Struct({
  branch: Schema.NonEmptyString.annotate({
    description: "The PR branch the clone checks out.",
  }),
  failing_checks: Schema.optionalKey(
    Schema.String.annotate({
      description: "Comma-separated failing check names (empty: see logs).",
    })
  ),
  failing_logs: Schema.optionalKey(
    Schema.String.annotate({
      description: "Truncated failing check logs (empty: none captured).",
    })
  ),
  head_sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).annotate({
    description:
      "The head the repair was dispatched for; the push lease pins to it.",
  }),
  pr: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description:
      "The PR being repaired; its branch is the only publish target.",
  }),
}).annotate({
  description:
    "Medic repair handoff (null on ordinary runs): the ci-red PR this run fixes, the pinned head the publish push is leased to, and the failing checks to turn green. Check output is untrusted reference data.",
});

const Issue = Schema.Struct({
  body: Schema.optionalKey(Schema.String),
  number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  title: Schema.String,
});

// owner/name, the shape both the worker contract and the run marker use.
const Repository = Schema.String.check(
  Schema.isPattern(/^[^/\s]+\/[^/\s]+$/u)
).annotate({ description: "owner/name" });

// The brief a Run hands its worker. run_id ties the run to its marker;
// repository and issue are what the agent works on; the rest is context the
// orchestrator may add. profile and workflow_version ride along on real
// briefs but are read by the entrypoint, not decoded here, so this contract
// stays exactly the fields brief.schema.json advertises.
export const Brief = Schema.Struct({
  constraints: Schema.optionalKey(Schema.Array(Schema.String)),
  issue: Issue,
  knowledge: Schema.optionalKey(Knowledge),
  repair: Schema.optionalKey(Schema.NullOr(Repair)),
  repository: Repository,
  run_id: Schema.NonEmptyString,
  verify_command: Schema.optionalKey(Schema.String),
}).annotate({
  description:
    "Typed run input mounted at /task/brief.json. Validated by the entrypoint before any work starts.",
  title: "Factory worker run input (ADR-001 D5)",
});

// Keep nullable type arrays in the published schema. Collapse only the
// generated object/string unions for which the other
// keywords are inapplicable to null, preserving their constraints and meaning.
const nullableTypes = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(nullableTypes);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const entries = Object.entries(value).map(([key, child]) => [
    key,
    nullableTypes(child),
  ]);
  const schema = Object.fromEntries(entries);
  if (entries.length === 1 && Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf;
    const nonNull = branches.find(
      (branch: { type?: string } | undefined) =>
        branch?.type === "object" || branch?.type === "string"
    );
    const nullBranch = branches.find(
      (branch: { type?: string } | undefined) =>
        branch?.type === "null" && Object.keys(branch).length === 1
    );
    const allowed = new Set([
      "type",
      "properties",
      "required",
      "additionalProperties",
      "minLength",
      "maxLength",
      "pattern",
      "description",
      "title",
    ]);
    if (
      branches.length === 2 &&
      nonNull &&
      nullBranch &&
      Object.keys(nonNull).every((key) => allowed.has(key))
    ) {
      return { ...nonNull, type: [nonNull.type, "null"] };
    }
  }
  return schema;
};

// The generated document is draft 2020-12. Definitions are lifted to $defs so
// a named subschema keeps a stable reference instead of being inlined twice.
export const briefJsonSchema = (): Record<string, unknown> => {
  const document = Schema.toJsonSchemaDocument(Brief);
  const definitions = Object.entries(document.definitions);
  return {
    $id: BRIEF_SCHEMA_ID,
    ...(nullableTypes(document.schema) as Record<string, unknown>),
    ...(definitions.length === 0
      ? {}
      : { $defs: nullableTypes(document.definitions) }),
  };
};

// The serialised form written to brief.schema.json. A trailing newline keeps
// the file diffable and matches the repository's text-file convention.
export const renderBriefSchema = (): string =>
  `${JSON.stringify(briefJsonSchema(), null, 2)}\n`;

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  writeFileSync(
    new URL("brief.schema.json", import.meta.url),
    renderBriefSchema()
  );
}
