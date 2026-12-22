import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { workloadActions } from "../action-choices.ts";
import { detailActions } from "../action-controls.ts";
import { savedViewsChild } from "../collection-saved-views/component.ts";
import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchWorkloads } from "./workloads-queries.ts";
import { decodeWorkloadsSearch } from "./workloads-search.ts";

export const WorkloadsPageDef = Html.component({
  children: ($) => ({
    actions: (() => {
      const { route } = $.props;
      const { data, state } = readStream($.queries.workloads);
      if (route._tag !== "Workloads" || state === "down" || !data) {
        return false;
      }
      const [namespace, kind, name] = route.params["*"].split("/");
      const { uid } = decodeWorkloadsSearch(route.search.state);
      if (kind !== "Deployment" && kind !== "StatefulSet") {
        return false;
      }
      const deployments =
        data.deploymentStatus === "live" ? data.deployments : [];
      const rows =
        kind === "Deployment" ? deployments : (data.statefulSets ?? []);
      const row = rows.find(
        (entry) =>
          entry.namespace === namespace &&
          entry.name === name &&
          (uid === undefined || uid === entry.uid)
      );
      return row !== undefined && detailActions(workloadActions(kind, row));
    })(),
    savedViews: savedViewsChild(
      $.props.route._tag === "Workloads" ? "workloads" : null,
      $.props.route._tag === "Workloads" ? $.props.route.search : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    Changed: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      revisions: Schema.optional(Schema.Literals(["all"])),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "namespace",
          "kind",
          "pods",
          "health",
          "age",
          "readiness",
        ])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "WorkloadsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { workloads: { args: () => ({}), query: WatchWorkloads } },
});
