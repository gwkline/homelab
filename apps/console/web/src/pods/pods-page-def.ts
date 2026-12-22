import { podLogsRestricted } from "@homelab/api/pod-logs";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { podActions } from "../action-choices.ts";
import { detailActions } from "../action-controls.ts";
import { savedViewsChild } from "../collection-saved-views/component.ts";
import { WatchEvents } from "../events/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchPod } from "./pod-detail-queries.ts";
import { WatchPods } from "./queries.ts";
import { WatchPodLogs } from "./watch-pod-logs.ts";

export const PodsPageDef = Html.component({
  children: ($) => ({
    actions:
      $.props.route._tag === "Pod" &&
      AsyncResult.isSuccess($.queries.pod) &&
      $.queries.pod.value.status === "live" &&
      $.queries.pod.value.pod !== null &&
      detailActions(podActions($.queries.pod.value.pod)),
    savedViews: savedViewsChild(
      $.props.route._tag === "Pods" ? "pods" : null,
      $.props.route._tag === "Pods" ? $.props.route.search : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    LogsChanged: {
      container: Schema.optional(Schema.NullOr(Schema.String)),
      follow: Schema.optional(Schema.Boolean),
      open: Schema.optional(Schema.Boolean),
      previous: Schema.optional(Schema.Boolean),
      search: Schema.optional(Schema.String),
      tailLines: Schema.optional(Schema.Literals([50, 100, 200])),
    },
    SearchChanged: {
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      page: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "namespace",
          "phase",
          "readiness",
          "restarts",
          "node",
        ])
      ),
    },
  }),
  model: Schema.Struct({
    logsContainer: Schema.NullOr(Schema.String),
    logsFollow: Schema.Boolean,
    logsOpen: Schema.Boolean,
    logsPrevious: Schema.Boolean,
    logsSearch: Schema.String,
    logsTailLines: Schema.Literals([50, 100, 200]),
    version: Schema.Finite,
  }),
  name: "PodsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    events: {
      args: ({ props }) => (props.route._tag === "Pod" ? {} : undefined),
      query: WatchEvents,
    },
    logs: {
      args: ({ model, props, queries }) => {
        if (
          !model.logsOpen ||
          props.route._tag !== "Pod" ||
          podLogsRestricted(props.route.params.namespace)
        ) {
          return;
        }
        if (!AsyncResult.isSuccess(queries.pod)) {
          return;
        }
        const { pod } = queries.pod.value;
        if (pod === null || pod.uid === null) {
          return;
        }
        const containerName =
          model.logsContainer ??
          pod.containers[0]?.name ??
          pod.initContainers[0]?.name;
        const container = [...pod.containers, ...pod.initContainers].find(
          (item) => item.name === containerName
        );
        if (
          container === undefined ||
          container.restarts === null ||
          !Number.isInteger(container.restarts) ||
          container.restarts < 0
        ) {
          return;
        }
        return {
          container: container.name,
          containerRestarts: container.restarts,
          follow: model.logsFollow,
          name: props.route.params.name,
          namespace: props.route.params.namespace,
          podUid: pod.uid,
          previous: model.logsPrevious,
          tailLines: model.logsTailLines,
        };
      },
      dropPrevious: true,
      query: WatchPodLogs,
    },
    pod: {
      args: ({ props }) =>
        props.route._tag === "Pod"
          ? {
              name: props.route.params.name,
              namespace: props.route.params.namespace,
            }
          : undefined,
      query: WatchPod,
    },
    pods: { args: () => ({}), query: WatchPods },
  },
});
