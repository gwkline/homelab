// The console's span naming convention: every span carries the
// service, the boundary it crossed, and the action, in one shape —
// `console.<boundary>.<action>` — so a trace reads as a story and
// dashboards group by boundary without any other knowledge. The
// server root of a request is `console.server.<route>`; a client
// call is `console.client.<boundary>.<action>`.
export const spanName = (
  boundary: "client" | "server",
  ...parts: readonly string[]
): string => `console.${boundary}.${parts.join(".")}`;

// The attributes every span carries: the boundary that created it,
// and the action it names, so a consumer never re-parses the span
// name to group.
export const spanAttributes = (
  boundary: "client" | "server",
  action: string
): Record<string, string> => ({
  "console.action": action,
  "console.boundary": boundary,
});
