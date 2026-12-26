import type { WatchStatus } from "@homelab/api/live";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { EmptyState } from "@homelab/design/EmptyState";
import { Status } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { StaleBanner } from "../data/stale-banner.ts";
import { AppRoute } from "../registry/routes.ts";
import { linkTo } from "../workloads/workloads-model.ts";
import type { T3CodeRuntime } from "./t3code-model.ts";
import { t3CodePromptLink } from "./t3code-model.ts";

import "./t3code.css";

export const T3CodeFeedNotice = <M>(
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

export const T3CodeLaunchLinks = <M>(
  h: Html.H<M>,
  launches: T3CodeRuntime["launches"],
  draftPath?: string
) =>
  launches.map(({ host, url }) =>
    h.a
      .key(url)
      .class("button", "button-secondary", "button-sm")
      .attrs({
        "aria-label": draftPath
          ? `Open draft in ${host} (new tab)`
          : `Open ${host} (new tab)`,
        href: draftPath ? new URL(draftPath, url).href : url,
        rel: "noopener noreferrer",
        target: "_blank",
      })
      .children(draftPath ? "Open draft" : `Open ${host}`)
  );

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
          return h.div
            .class("apps-tool-actions")
            .children(
              T3CodeLaunchLinks(h, row.launches),
              promptPath === null
                ? null
                : h.div
                    .class("apps-tool-actions")
                    .children(T3CodeLaunchLinks(h, row.launches, promptPath))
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

export const T3CodePromptField = <M>(
  h: Html.H<M>,
  id: string,
  prompt: string,
  tooLong: boolean,
  onInput: (value: string) => M
) =>
  h.div
    .class("field", "t3code-compose")
    .attrs({ "data-invalid": tooLong ? "" : undefined })
    .children(
      h.label
        .attrs({ for: id })
        .class("field-label")
        .children("New thread prompt"),
      // ui-field: Prompt drafts support line breaks; TextField is single-line.
      h.textarea
        .attrs({
          "aria-describedby": tooLong ? `${id}-help ${id}-error` : `${id}-help`,
          "aria-invalid": tooLong ? "true" : undefined,
          autoComplete: "off",
          id,
          rows: "3",
        })
        .class("field-control", "t3code-prompt")
        .value(prompt)
        .on("input", ({ value }) => onInput(value)),
      h.p
        .attrs({ id: `${id}-help` })
        .class("muted")
        .children(
          "Type a prompt, then choose Open draft on a paired runtime to review and send it in T3 Code. The prompt is part of the link, so leave out secrets."
        ),
      tooLong
        ? h.p
            .attrs({ id: `${id}-error`, role: "alert" })
            .class("field-error")
            .children(
              "This prompt is too long for a T3 Code link. Shorten it to open a draft."
            )
        : null
    );

export const T3CodePanel = <M>(
  h: Html.H<M>,
  rows: readonly T3CodeRuntime[],
  inventoryAvailable: boolean,
  prompt: string,
  onInput: (value: string) => M
) => {
  const promptLink = t3CodePromptLink(prompt);
  return h.div.class("t3code-panel-content").children(
    rows.some((row) => row.launches.length > 0)
      ? T3CodePromptField(
          h,
          "t3code-panel-prompt",
          prompt,
          promptLink.kind === "too-long",
          onInput
        )
      : null,
    rows.length === 0
      ? EmptyState(h, {
          icon: "command",
          reason: inventoryAvailable
            ? "No T3 Code runtimes observed."
            : "No runtimes can be shown with the data available.",
        })
      : RuntimeList(
          h,
          rows,
          promptLink.kind === "ready" ? promptLink.path : null
        )
  );
};
