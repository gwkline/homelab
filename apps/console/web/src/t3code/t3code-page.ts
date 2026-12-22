import type { WatchStatus } from "@homelab/api/live";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { EmptyState } from "@homelab/design/EmptyState";
import { PageLayout } from "@homelab/design/PageLayout";
import { Status } from "@homelab/design/Status";
import { Layer, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { readStream } from "../data/reading.ts";
import { StaleBanner } from "../data/stale-banner.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "../services/queries.ts";
import { ServicesClientLive } from "../services/services-client.ts";
import { linkTo } from "../workloads/workloads-model.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import type { T3CodeRuntime } from "./t3code-model.ts";
import {
  maxT3CodePromptLength,
  t3CodePromptLink,
  t3CodeRuntimes,
} from "./t3code-model.ts";
import { T3CodeNav } from "./t3code-route.ts";

import "./t3code.css";

const messages = UiSchema.TaggedEnum({
  PromptChanged: { value: Schema.String },
});

const Page = Html.component({
  message: messages,
  model: Schema.Struct({ prompt: Schema.String }),
  name: "T3CodePage",
  queries: {
    pods: { args: () => ({}), query: WatchPods },
    services: { args: () => ({}), query: WatchServices },
    workloads: { args: () => ({}), query: WatchWorkloads },
  },
});

const FeedNotice = <M>(
  h: Html.H<M>,
  name: string,
  reading: Reading<unknown>,
  status: WatchStatus | undefined
) => {
  if (reading.state === "down") {
    return StaleBanner(h, reading, name.toLowerCase());
  }
  if (status === "live") {
    return null;
  }
  const subject = name.toLowerCase();
  let message = `Waiting for ${subject} updates…`;
  if (status === "permission-denied") {
    message = `No access to ${subject} data. Any ${subject} shown may be out of date.`;
  } else if (reading.asOf !== null) {
    message = `${name} updates paused. Any ${subject} shown may be out of date.`;
  }
  return h.p.class("stale-banner").attrs({ role: "status" }).children(message);
};

const RuntimeDetails = <M>(h: Html.H<M>, row: T3CodeRuntime) => {
  const { workload } = row;
  const links = [
    ...(workload === undefined
      ? []
      : [
          {
            href: linkTo(
              {
                kind: "StatefulSet",
                name: workload.name,
                namespace: workload.namespace,
                pods: [],
                uid: workload.uid ?? null,
              },
              {}
            ),
            label: "App details",
          },
        ]),
    ...row.pods.map(({ name, namespace }) => ({
      href: AppRoute.Pod.href({ params: { name, namespace } }),
      label: `Pod: ${name}`,
    })),
  ];
  return links.length === 0
    ? "Not available"
    : h.div
        .class("t3code-runtime-links")
        .children(
          links.map(({ href, label }) =>
            h.a.key(href).attrs({ href }).children(label)
          )
        );
};

const RuntimeList = <M>(
  h: Html.H<M>,
  rows: readonly T3CodeRuntime[],
  promptPath: string | null
) =>
  h.div.class("t3code-runtime-list").children(
    DataTableNarrow(h, {
      caption: "T3 Code runtimes",
      cardValue: (row: T3CodeRuntime, key) => {
        if (key === "readiness") {
          const { detail, kind, label } = row.readiness;
          return h.div.children(
            Status(h, kind, label),
            detail === undefined ? null : h.div.class("muted").children(detail)
          );
        }
        if (key === "launch" && row.launches.length > 0) {
          return h.div.class("t3code-runtime-links").children(
            row.launches.map(({ host, url }) =>
              h.div
                .key(url)
                .class("t3code-runtime-links")
                .children(
                  h.a
                    .attrs({
                      "aria-label": `Open ${host} (new tab)`,
                      href: url,
                      rel: "noopener noreferrer",
                      target: "_blank",
                    })
                    .children(`Open ${host}`),
                  promptPath === null
                    ? null
                    : h.a
                        .attrs({
                          "aria-label": `Open draft in ${host} (new tab)`,
                          href: new URL(promptPath, url).href,
                          rel: "noopener noreferrer",
                          target: "_blank",
                        })
                        .children("Open draft")
                )
            )
          );
        }
        if (key === "details") {
          return RuntimeDetails(h, row);
        }
      },
      columns: [
        {
          cell: (row) => `${row.namespace}/${row.name}`,
          key: "name",
          label: "Runtime",
          priority: 1,
        },
        {
          cell: (row) => row.readiness.label,
          key: "readiness",
          label: "Readiness",
          priority: 2,
        },
        {
          cell: () => "No launch address reported",
          key: "launch",
          label: "Launch",
          priority: 3,
        },
        {
          cell: () => "Not available",
          key: "details",
          label: "Details",
          priority: 4,
        },
      ],
      empty: "No T3 Code runtimes observed.",
      mode: "cards",
      rowKey: (row) => `${row.namespace}/${row.name}`,
      rows,
    })
  );

const T3CodePage = Page.make({
  init: () => ({ prompt: "" }),
  update: {
    PromptChanged: ($, { value }) => $.evolve({ prompt: value }),
  },
  view: (h, model) => {
    const workloads = readStream(h.queries.workloads);
    const services = readStream(h.queries.services);
    const pods = readStream(h.queries.pods);
    const workloadsStatus = workloads.data?.statefulSetsStatus;
    const ingressStatus = services.data?.ingressesStatus;
    const podsStatus = pods.data?.status;
    const rows = t3CodeRuntimes(
      workloads.data?.statefulSets ?? [],
      services.data?.ingresses ?? [],
      pods.data?.pods ?? [],
      pods.state === "live"
    );
    const promptLink = t3CodePromptLink(model.prompt);
    const promptTooLong = promptLink.kind === "too-long";
    const inventoryAvailable =
      workloads.state !== "down" &&
      workloadsStatus === "live" &&
      services.state !== "down" &&
      ingressStatus === "live";
    return PageLayout(h, {
      body:
        rows.length === 0
          ? EmptyState(h, {
              icon: T3CodeNav.icon,
              reason: inventoryAvailable
                ? "No T3 Code runtimes observed."
                : "No runtimes can be shown with the data available.",
            })
          : RuntimeList(
              h,
              rows,
              promptLink.kind === "ready" ? promptLink.path : null
            ),
      layout: "collection",
      notice: h.div.children(
        h.p
          .class("muted")
          .children(
            "See which T3 Code runtimes are ready and open them on your tailnet."
          ),
        FeedNotice(h, "Workloads", workloads, workloadsStatus),
        FeedNotice(h, "Launch addresses", services, ingressStatus),
        FeedNotice(h, "Pods", pods, podsStatus)
      ),
      title: T3CodeNav.label,
      toolbar: rows.some((row) => row.launches.length > 0)
        ? h.div
            .class("field", "t3code-compose")
            .attrs({ "data-invalid": promptTooLong ? "" : undefined })
            .children(
              h.label
                .attrs({ for: "t3code-prompt" })
                .class("field-label")
                .children("New thread prompt"),
              // ui-field: Prompt drafts support line breaks; TextField is single-line.
              h.textarea
                .attrs({
                  "aria-describedby": promptTooLong
                    ? "t3code-prompt-help t3code-prompt-error"
                    : "t3code-prompt-help",
                  "aria-invalid": promptTooLong ? "true" : undefined,
                  autoComplete: "off",
                  id: "t3code-prompt",
                  maxlength: String(maxT3CodePromptLength),
                  rows: "3",
                })
                .class("field-control", "t3code-prompt")
                .value(model.prompt)
                .on("input", ({ value }) => messages.PromptChanged({ value })),
              h.p
                .attrs({ id: "t3code-prompt-help" })
                .class("muted")
                .children(
                  "Type a prompt, then choose Open draft on a paired runtime to review and send it in T3 Code. The prompt is part of the link, so leave out secrets."
                ),
              promptTooLong
                ? h.p
                    .attrs({ id: "t3code-prompt-error", role: "alert" })
                    .class("field-error")
                    .children(
                      "This prompt is too long for a T3 Code link. Shorten it to open a draft."
                    )
                : null
            )
        : null,
    });
  },
});

export const T3CodePageLive = T3CodePage.pipe(
  Component.provide([
    WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive)),
    WatchServices.layer.pipe(Layer.provide(ServicesClientLive)),
    WatchPods.layer,
  ])
);
