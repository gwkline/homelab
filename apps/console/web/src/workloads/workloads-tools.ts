import { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import type { T3CodeRuntime } from "../t3code/t3code-model.ts";
import { t3CodePromptLink, t3CodeRuntimes } from "../t3code/t3code-model.ts";
import {
  T3CodeFeedNotice,
  T3CodeLaunchLinks,
  T3CodePanel,
  T3CodePromptField,
} from "../t3code/t3code-tools.ts";
import type { Group } from "./workloads-model.ts";
import { identity } from "./workloads-model.ts";
import type { WorkloadsModel } from "./workloads-page-def.ts";
import {
  WorkloadsPageDef as Page,
  WorkloadsMessage as Message,
} from "./workloads-page-def.ts";

export const hermesPanelRef = Html.ref("apps-hermes-panel", "div");

const Disclosure = <M>(
  h: Html.H<M>,
  label: string,
  controls: string,
  expanded: boolean,
  message: M
) =>
  // ui-button: A disclosure exposes its expanded state and points to its panel.
  h.button
    .class("button", "button-secondary", "button-sm")
    .attrs({
      "aria-controls": controls,
      "aria-expanded": expanded ? "true" : "false",
      type: "button",
    })
    .on("click", message)
    .children(label);

const RowActions = (
  h: Html.H<typeof Message.Type>,
  group: Group,
  model: WorkloadsModel,
  rows: readonly T3CodeRuntime[]
) => {
  if (group.name === "hermes" && group.kind !== "ReplicaSet") {
    return h.div
      .class("apps-tool-actions")
      .children(
        Disclosure(
          h,
          "Run task",
          "apps-hermes-panel",
          model.hermesOpen,
          Message.HermesOpenedFromRow()
        )
      );
  }
  const runtime = rows.find(
    (row) =>
      row.namespace === group.namespace &&
      row.name === group.name &&
      (row.workload === undefined || group.kind === "StatefulSet")
  );
  if (!runtime?.launches.length) {
    return null;
  }
  const draft = t3CodePromptLink(model.prompt);
  const composer = `app-thread-${encodeURIComponent(identity(group))}`;
  const expanded = model.composerOpen && model.composer === composer;
  return h.div
    .class("apps-row-tools")
    .children(
      h.div
        .class("apps-tool-actions")
        .children(
          T3CodeLaunchLinks(h, runtime.launches),
          Disclosure(
            h,
            "New thread",
            composer,
            expanded,
            Message.ThreadToggled({ composer })
          )
        ),
      h.div
        .attrs({ hidden: expanded ? undefined : "", id: composer })
        .children(
          expanded
            ? [
                T3CodePromptField(
                  h,
                  `${composer}-prompt`,
                  model.prompt,
                  draft.kind === "too-long",
                  (value) => Message.PromptChanged({ panel: false, value })
                ),
                draft.kind === "ready"
                  ? h.div
                      .class("apps-tool-actions")
                      .children(
                        T3CodeLaunchLinks(h, runtime.launches, draft.path)
                      )
                  : null,
              ]
            : null
        )
    );
};

export const workloadsTools = Page.fragment((h, model: WorkloadsModel) => {
  const workloads = readStream(h.queries.workloads);
  const services = readStream(h.queries.services);
  const pods = readStream(h.queries.pods);
  const workloadsStatus = workloads.data?.statefulSetsStatus;
  const ingressStatus = services.data?.ingressesStatus;
  const rows = t3CodeRuntimes(
    workloads.data?.statefulSets ?? [],
    services.data?.ingresses ?? [],
    pods.data?.pods ?? [],
    pods.state === "live"
  );
  const inventoryAvailable =
    workloads.state !== "down" &&
    workloadsStatus === "live" &&
    services.state !== "down" &&
    ingressStatus === "live";
  const showT3Code =
    rows.length > 0 || model.t3codeOpen || h.props.route._tag === "T3Code";

  return {
    actions: h.div
      .class("apps-tool-actions")
      .children(
        showT3Code
          ? Disclosure(
              h,
              "T3 Code",
              "apps-t3code-panel",
              model.t3codeOpen,
              Message.T3CodeToggled()
            )
          : null,
        Disclosure(
          h,
          "Run Hermes task",
          "apps-hermes-panel",
          model.hermesOpen,
          Message.HermesToggled()
        )
      ),
    panels: h.div.class("apps-tool-panels").children(
      h.section
        .class("apps-tool-panel")
        .attrs({
          "aria-labelledby": "apps-t3code-title",
          hidden: model.t3codeOpen ? undefined : "",
          id: "apps-t3code-panel",
        })
        .children(
          model.t3codeOpen
            ? [
                h.h2.attr("id", "apps-t3code-title").children("T3 Code"),
                T3CodeFeedNotice(h, "Workloads", workloads, workloadsStatus),
                T3CodeFeedNotice(
                  h,
                  "Launch addresses",
                  services,
                  ingressStatus
                ),
                T3CodeFeedNotice(h, "Pods", pods, pods.data?.status),
                T3CodePanel(
                  h,
                  rows,
                  inventoryAvailable,
                  model.panelPrompt,
                  (value) => Message.PromptChanged({ panel: true, value })
                ),
              ]
            : null
        ),
      h.div
        .ref(hermesPanelRef)
        .attrs({
          hidden: model.hermesOpen ? undefined : "",
          id: "apps-hermes-panel",
          tabindex: "-1",
        })
        .children(h.children.hermes())
    ),
    rowActions: (group: Group) => RowActions(h, group, model, rows),
  };
});
