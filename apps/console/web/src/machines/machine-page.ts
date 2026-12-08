// One machine's page: the facts from Kubernetes, the pods scheduled
// there, and the load chart. Every panel degrades independently — a
// metrics outage dims the chart but the page still answers.
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../routes.ts";
import { GetMachineLoad, MachineQueries, WatchMachinePods } from "./queries.ts";

const MachineMessage = UiSchema.TaggedEnum({});

export const MachinePageDef = Html.component({
  message: MachineMessage,
  model: Schema.Struct({}),
  name: "MachinePage",
  props: Schema.Struct({ machine: Schema.String }),
  queries: {
    load: {
      args: ({ props }) => ({ machine: props.machine }),
      query: GetMachineLoad,
    },
    pods: {
      args: ({ props }) => ({ machine: props.machine }),
      query: WatchMachinePods,
    },
  },
});

const Sparkline = MachinePageDef.fragment(
  (h, points: readonly { readonly at: number; readonly value: number }[]) => {
    if (points.length < 2) {
      return h.p.class("chart-empty").children("Not enough samples yet.");
    }
    const width = 240;
    const height = 48;
    const values = points.map((point) => point.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min === 0 ? 1 : max - min;
    const path = points
      .map((point, index) => {
        const x = (index / (points.length - 1)) * width;
        const y = height - ((point.value - min) / span) * height;
        return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    return h.svg
      .attrs({
        "aria-hidden": "true",
        class: "sparkline",
        viewBox: `0 0 ${width} ${height}`,
      })
      .children(
        h.path.attrs({ class: "sparkline-path", d: path, fill: "none" })
      );
  }
);

const Load = MachinePageDef.fragment((h, machine: string) =>
  AsyncResult.match(h.queries.load, {
    onFailure: () =>
      h.p
        .attr("role", "status")
        .children("Metrics unavailable — kubernetes facts still live below."),
    onInitial: () => h.p.attr("role", "status").children("Loading load…"),
    onSuccess: ({ value }) =>
      h.section
        .attrs({ "aria-label": `Load for ${machine}` })
        .class("load")
        .children(
          h.div
            .class("load-figures")
            .children(
              h.p
                .class("load-figure")
                .children(
                  "CPU ",
                  h.span
                    .class("data")
                    .children(`${value.cpuPercent.toFixed(0)}%`)
                ),
              h.p
                .class("load-figure")
                .children(
                  "Memory ",
                  h.span
                    .class("data")
                    .children(`${value.memoryPercent.toFixed(0)}%`)
                )
            ),
          value.cpuHistory.length === 0
            ? h.p.class("chart-empty").children("No CPU history.")
            : Sparkline(h, value.cpuHistory)
        ),
  })
);

const Pods = MachinePageDef.fragment((h) =>
  AsyncResult.match(h.queries.pods, {
    onFailure: () => h.p.attr("role", "alert").children("Pods unavailable."),
    onInitial: () => h.p.attr("role", "status").children("Loading pods…"),
    onSuccess: ({ value }) => {
      if (value.pods.length === 0) {
        return h.p.attr("role", "status").children("Nothing scheduled here.");
      }
      return h.table
        .attrs({ "aria-label": "Pods on this machine" })
        .class("machine-table")
        .children(
          h.thead.children(
            h.tr.children(
              h.th.children("Pod"),
              h.th.children("Namespace"),
              h.th.children("Phase"),
              h.th.children("Restarts")
            )
          ),
          h.tbody.children(
            value.pods.map((pod) =>
              h.tr.key(pod.namespace + pod.name).children(
                h.td.children(pod.name),
                h.td.children(pod.namespace),
                h.td.children(
                  h.span
                    .attrs({
                      "data-status":
                        pod.waitingReason === null
                          ? pod.phase.toLowerCase()
                          : "waiting",
                    })
                    .class("machine-status")
                    .children(pod.waitingReason ?? pod.phase)
                ),
                h.td.children(
                  h.span.class("data").children(String(pod.restarts))
                )
              )
            )
          )
        );
    },
  })
);

export const MachinePage = MachinePageDef.make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.section
      .attrs({ "aria-label": `Machine ${h.props.machine}` })
      .class("page")
      .children(
        h.header
          .class("page-header")
          .children(
            h.h1.class("page-title").children(h.props.machine),
            h.a
              .attr("href", AppRoute.Machines.href())
              .class("back-link")
              .children("All machines")
          ),
        Load(h, h.props.machine),
        Pods(h)
      ),
});

// The page owns its query layers; the entry owns only the transport.
export const MachinePageLive = MachinePage.pipe(
  Component.provide(MachineQueries)
);
