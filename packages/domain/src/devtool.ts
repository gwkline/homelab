import { Schema } from "effect";

// The sections a tool card is grouped under. The console owns its catalogue,
// so this is a closed set: adding a tool in a new area is a deliberate change
// here, not a string that each page has to group by guessing.
export const DevToolCategory = Schema.Literals([
  "observability",
  "kubernetes",
  "data",
  "agents",
  "knowledge",
]);
export type DevToolCategory = typeof DevToolCategory.Type;

// The in-cluster probe a tool declares: the Service to reach and the path on
// it that answers. The service and namespace are joined into a DNS name, so
// an empty one would address the wrong host; the path is appended to the
// port, so it has to start with "/" to form a real URL.
const probePath = Schema.String.check(Schema.isPattern(/^\//u));
const probePort = Schema.Int.check(
  Schema.isBetween({ maximum: 65_535, minimum: 1 })
);

export const DevToolProbe = Schema.Struct({
  namespace: Schema.NonEmptyString,
  path: probePath,
  port: probePort,
  service: Schema.NonEmptyString,
});
export type DevToolProbe = typeof DevToolProbe.Type;

// How a card's health is judged. The four are distinct on purpose: healthy
// and unhealthy come from the cluster, unconfigured means the catalogue
// cannot check the tool yet, and disabled is a deliberate choice that is
// never probed.
export const DevToolStatus = Schema.Literals([
  "healthy",
  "unhealthy",
  "unconfigured",
  "disabled",
]);
export type DevToolStatus = typeof DevToolStatus.Type;

// A tool as the catalogue declares it. The icon is a lucide component name:
// an open set that the web falls back from, so it stays a string rather than
// a literal union that would need editing for every new glyph. urlTemplate
// carries the "{tailnet}" placeholder because the suffix is discovered at
// runtime, never checked in.
export const DevTool = Schema.Struct({
  category: DevToolCategory,
  // The repository path that has to be applied before the tool is usable.
  dependsOn: Schema.NonEmptyString,
  description: Schema.String,
  // false is an intentional choice: the card is shown as disabled and never
  // probed. An enabled tool is expected to declare a probe; the catalogue
  // test enforces that policy.
  enabled: Schema.Boolean,
  icon: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  // true means the tool forbids framing; the console links out instead.
  noEmbed: Schema.Boolean,
  // null only where no check makes sense yet.
  probe: Schema.NullOr(DevToolProbe),
  // https://<host>.{tailnet}; the suffix is substituted when a card is built.
  urlTemplate: Schema.NonEmptyString,
});
export type DevTool = typeof DevTool.Type;

// The health an evaluation produced for one tool. status is the verdict;
// detail explains it in the words the card shows; url is the resolved launch
// link, null while the tailnet suffix is unknown. detail and url stay null
// when there is nothing to say rather than becoming empty strings.
export const DevToolHealth = Schema.Struct({
  detail: Schema.NullOr(Schema.String),
  status: DevToolStatus,
  url: Schema.NullOr(Schema.NonEmptyString),
});
export type DevToolHealth = typeof DevToolHealth.Type;

// One card as the page renders it: the declared tool and the reading the
// evaluator produced. Keeping the two side by side means the page never has
// to re-derive health from the catalogue or lose the probe that made it.
export const DevToolState = Schema.Struct({
  health: DevToolHealth,
  tool: DevTool,
});
export type DevToolState = typeof DevToolState.Type;
