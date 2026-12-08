import { Schema } from "effect";
import { Route } from "effect/ui";

// The exemplar's routes: the machines table with its whole view state in
// the URL (sort, filter), and the per-machine detail page. Later slices
// extend this union with their own pages.
export const AppRoute = Route.union({
  Machine: Route.make("/machines/:name", { params: { name: Schema.String } }),
  Machines: Route.make("/machines", {
    search: {
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
      filter: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "status",
          "roles",
          "ip",
          "cpu",
          "memory",
          "disk",
          "age",
        ])
      ),
    },
  }),
  NotFound: Route.make("/*", {}),
});
export type AppRoute = typeof AppRoute.Type;
