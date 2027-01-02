import {
  ExecutorHealth,
  executorHealthPath,
  safeExecutorReconnect,
} from "@homelab/api/executor-health";
import type { ExecutorAppState } from "@homelab/api/executor-health";
import { Button } from "@homelab/design/Button";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { PageLayout } from "@homelab/design/PageLayout";
import { StatusBadge } from "@homelab/design/Status";
import type { StatusKind } from "@homelab/design/Status";
import { Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";

import "./executor.css";

const Failure = Schema.Literals(["denied", "unavailable"]);
const Reading = Schema.Union([
  ExecutorHealth,
  Failure,
  Schema.Literal("loading"),
]);
const Message = UiSchema.TaggedEnum({
  Loaded: { reading: Reading },
  Refresh: {},
});

class ReadHealth extends Command.Service<ReadHealth>()("executor/ReadHealth", {
  args: {},
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.get(executorHealthPath)
          );
          if (response.status === 403) {
            return Message.Loaded({ reading: "denied" });
          }
          if (response.status !== 200) {
            return Message.Loaded({ reading: "unavailable" });
          }
          const reading =
            yield* HttpClientResponse.schemaBodyJson(ExecutorHealth)(response);
          return Message.Loaded({ reading });
        }).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            cache: "no-store",
            credentials: "same-origin",
            redirect: "error",
          }),
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed(() => Message.Loaded({ reading: "unavailable" }))
        )
    )
  );
}

const statuses: Record<ExecutorAppState, readonly [StatusKind, string]> = {
  account_linked: ["ok", "Account linked"],
  expired: ["danger", "Credentials expired or rejected"],
  health_unknown: ["unknown", "Health unknown"],
  installed: ["neutral", "Installed · no linked account observed"],
  stale: ["warn", "Check no longer current"],
};

type Integration = ExecutorHealth["integrations"][number];
type HealthMessage = typeof Message.Type;
const columns = [
  {
    cell: (row: Integration) => row.app,
    key: "app",
    label: "App",
    priority: 0,
  },
  {
    cell: (row: Integration) => statuses[row.state][1],
    key: "state",
    label: "Last observed state",
    priority: 1,
  },
  { cell: () => "—", key: "action", label: "Accounts", priority: 2 },
] as const;

const results = (h: Html.H<HealthMessage>, rows: readonly Integration[]) => {
  const cellValue = (
    row: Integration,
    key: (typeof columns)[number]["key"]
  ) => {
    if (key === "state") {
      return StatusBadge(h, ...statuses[row.state]);
    }
    if (key !== "action") {
      return;
    }
    const href = safeExecutorReconnect(row.reconnectUrl);
    return href === null
      ? undefined
      : h.a
          .attrs({ href, rel: "noopener noreferrer", target: "_blank" })
          .children(
            row.state === "expired"
              ? "Reconnect in Executor"
              : "Open in Executor"
          );
  };
  const options = {
    caption: "Executor integrations",
    columns,
    empty: "No installed apps were reported by Executor.",
    rowKey: (row: Integration) => row.app,
    rows,
  };
  return h.div.children(
    h.div
      .class("executor-wide")
      .children(
        DataTableNarrow(h, { ...options, mode: "table", tableValue: cellValue })
      ),
    h.div
      .class("executor-narrow")
      .children(
        DataTableNarrow(h, { ...options, cardValue: cellValue, mode: "cards" })
      )
  );
};

const healthBody = (h: Html.H<HealthMessage>, reading: typeof Reading.Type) => {
  if (reading === "loading") {
    return h.p.attr("role", "status").children("Checking Executor…");
  }
  if (reading === "denied") {
    return InlineAlert(h, {
      kind: "warn",
      reason: "Only the Console owner can view Executor integration health.",
      role: "alert",
    });
  }
  if (reading === "unavailable" || reading.state === "endpoint_failure") {
    return InlineAlert(h, {
      kind: "danger",
      reason: "Executor integration health is unavailable.",
      role: "alert",
    });
  }
  if (reading.state === "disabled") {
    return h.p
      .attr("role", "status")
      .children("Executor integration health is turned off.");
  }
  const timestamp = reading.lastSuccessfulCheckAt;
  const formatted = timestamp === null ? null : new Date(timestamp);
  return h.div.class("executor-health").children(
    reading.state === "stale"
      ? InlineAlert(h, {
          kind: "warn",
          reason:
            "Executor could not be checked. Showing the last successful result.",
          role: "alert",
        })
      : null,
    timestamp === null ||
      formatted === null ||
      !Number.isFinite(formatted.getTime())
      ? null
      : h.p.children(
          "Last successful check: ",
          h.time
            .attr("datetime", timestamp)
            .children(formatted.toLocaleString())
        ),
    results(h, reading.integrations)
  );
};

const ExecutorPage = Html.component({
  message: Message,
  model: Schema.Struct({ reading: Reading }),
  name: "ExecutorHealthPage",
}).make({
  init: ($) => $.set({ reading: "loading" }).run(ReadHealth.make({})),
  update: {
    Loaded: ($, { reading }) => $.evolve({ reading }),
    Refresh: ($) => $.evolve({ reading: "loading" }).run(ReadHealth.make({})),
  },
  view: (h, { reading }) =>
    PageLayout(h, {
      actions:
        reading === "denied" ||
        (typeof reading !== "string" && !reading.enabled)
          ? undefined
          : Button(h, {
              disabled: reading === "loading",
              label:
                reading === "unavailable" ||
                (typeof reading !== "string" &&
                  (reading.state === "endpoint_failure" ||
                    reading.state === "stale"))
                  ? "Retry"
                  : "Check now",
              onClick: Message.Refresh(),
              variant: "secondary",
            }),
      body: healthBody(h, reading),
      breadcrumbs: [
        { href: AppRoute.Personal.href(), label: "Personal" },
        { label: "Executor integrations" },
      ],
      layout: "collection",
      title: "Executor integrations",
    }),
});

export const ExecutorPageLive = Component.provide(ExecutorPage, [
  ReadHealth.layer.pipe(Layer.provide(FetchHttpClient.layer)),
]);
