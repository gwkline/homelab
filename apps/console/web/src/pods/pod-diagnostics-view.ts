// slop: one lazy Pod detail fragment keeps diagnostics controls and states together
import type { EventsWatch, TimelineEvent } from "@homelab/api/events";
import type { PodLogsWatch } from "@homelab/api/machines";
import type { Pod, PodTermination } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import type { PodLogChange, PodLogControls } from "./pod-detail-view.ts";
import { warningEventsForPod } from "./pod-diagnostics.ts";

export const containerStateLabel = (container: Pod["containers"][number]) => {
  const { state } = container;
  if (state === null) {
    return "Unavailable";
  }
  if (state._tag === "Running") {
    return "Running";
  }
  if (state._tag === "Waiting") {
    return state.reason === null
      ? "Waiting"
      : `Waiting · ${state.reason.slice(0, 120)}`;
  }
  return state.reason === null
    ? `Terminated · exit ${state.exitCode}`
    : `Terminated · exit ${state.exitCode} · ${state.reason.slice(0, 120)}`;
};

const terminationDetails = <M>(h: Html.H<M>, value: PodTermination) =>
  h.dl
    .class("pod-termination-details")
    .children(
      h.div.children(
        h.dt.children("Reason"),
        h.dd.children(value.reason?.slice(0, 120) ?? "Unreported")
      ),
      h.div.children(
        h.dt.children("Exit code"),
        h.dd.children(String(value.exitCode))
      ),
      h.div.children(
        h.dt.children("Started"),
        h.dd.children(value.startedAt ?? "Unreported")
      ),
      h.div.children(
        h.dt.children("Finished"),
        h.dd.children(value.finishedAt ?? "Unreported")
      )
    );

const diagnosticContainer = <M>(
  h: Html.H<M>,
  kind: "Container" | "Init container",
  container: Pod["containers"][number]
) => {
  const current =
    container.state?._tag === "Terminated" ? container.state : null;
  return h.article
    .key(`${kind}/${container.name}`)
    .class("pod-diagnostic-container")
    .children(
      h.h3.children(`${kind}: ${container.name}`),
      h.p.children(`Current state: ${containerStateLabel(container)}`),
      h.p.children(
        `Restart count: ${container.restarts === null ? "Unavailable" : container.restarts}`
      ),
      current === null
        ? h.p.children("No current termination details reported.")
        : h.div.children(
            h.h4.children("Current termination"),
            terminationDetails(h, current)
          ),
      container.previousTermination === null
        ? h.p.children("No previous termination reported.")
        : h.div.children(
            h.h4.children("Previous termination"),
            terminationDetails(h, container.previousTermination)
          )
    );
};

const eventSourceMessage = (reading: Reading<EventsWatch>): string => {
  if (
    reading.state === "denied" ||
    reading.data?.status === "permission-denied"
  ) {
    return "Warning Events access denied; Pod diagnostics remain available.";
  }
  if (reading.state === "down" || reading.data?.status === "reconnecting") {
    return "Warning Events are reconnecting; showing the last observed data where available.";
  }
  return reading.data === null
    ? "Loading the shared Warning Events feed."
    : "Live Warning Events feed; only Events with this Pod UID are associated below.";
};

const eventObservation = (
  pod: Pod | null,
  matching: readonly TimelineEvent[] | null
): string => {
  if (pod === null) {
    return "This Pod is absent from the current snapshot. Its UID is unknown, so Events are not attributed to a same-name replacement.";
  }
  if (pod.uid === null) {
    return "This Pod has no observed UID. Events cannot be matched safely to this instance.";
  }
  if (matching === null) {
    return "Warning Events are not currently available for this Pod identity.";
  }
  if (matching.length === 0) {
    return "No retained Warning Events match this Pod UID.";
  }
  return `${matching.length} retained Warning Event${matching.length === 1 ? "" : "s"} match this Pod UID.`;
};

const logStatusMessage = (
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  logData: PodLogsWatch | null,
  blockedMessage: string | null,
  visibleLineCount: number,
  controls: PodLogControls
): string => {
  if (blockedMessage !== null) {
    return blockedMessage;
  }
  if (logData === null) {
    return AsyncResult.isFailure(logs)
      ? "Logs are unavailable or access was denied. No response body or log text is shown in the error."
      : "Waiting for the bounded log request…";
  }
  if (logData.status === "denied") {
    return "Pod log access was denied. Ask an administrator to review the Console pod/log permission.";
  }
  if (logData.status === "previous-missing") {
    return "No previous container log is available.";
  }
  if (logData.status === "unavailable") {
    return "Logs are unavailable for this Pod identity or the stream ended unexpectedly.";
  }
  if (logData.status === "stale") {
    return "The follow stream stopped at its safety bound or ended. Showing only the last observed redacted lines.";
  }
  return `${visibleLineCount} redacted lines · bounded tail ${controls.logsTailLines} · ${controls.logsFollow ? "following" : "paused"}`;
};

const logStatusRole = (
  blockedMessage: string | null,
  staleLogs: boolean,
  logData: PodLogsWatch | null,
  failed: boolean
): "alert" | "status" => {
  if (blockedMessage !== null && !staleLogs) {
    return "status";
  }
  if (
    failed ||
    logData?.status === "denied" ||
    logData?.status === "unavailable"
  ) {
    return "alert";
  }
  return "status";
};

// slop: the diagnostics panel maps independent live sources and mutually exclusive states into one accessible section.
// oxlint-disable-next-line complexity -- finite live data maps into one accessible detail panel.
export const PodDiagnostics = <M>(
  h: Html.H<M>,
  pod: Pod | null,
  eventReading: Reading<EventsWatch>,
  namespace: string,
  name: string,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) => {
  const eventHref = AppRoute.Events.href({
    search: {
      ...(pod?.uid === null || pod?.uid === undefined
        ? {}
        : { objectUid: pod.uid }),
      involved: `Pod/${name}`,
      objectNamespace: namespace,
      type: "Warning",
    },
  });
  const unavailable =
    eventReading.data === null ||
    (eventReading.data.status === "permission-denied" &&
      eventReading.data.lastUpdatedAt === null);
  const sourceMessage = eventSourceMessage(eventReading);
  const matching =
    unavailable || pod === null
      ? null
      : warningEventsForPod(eventReading.data?.events ?? [], pod);
  const observation = eventObservation(pod, matching);
  const logData = AsyncResult.isSuccess(logs) ? logs.value : null;
  const containers = [
    ...(pod?.containers ?? []),
    ...(pod?.initContainers ?? []),
  ];
  const selectedContainer = controls.logsContainer ?? containers[0]?.name ?? "";
  const selected = containers.find(
    (container) => container.name === selectedContainer
  );
  const staleLogs =
    logData !== null &&
    (logData.podUid !== pod?.uid ||
      selected?.restarts !== logData.containerRestarts);
  const visibleLines = (logData?.lines ?? []).filter((line) =>
    line.line
      .toLocaleLowerCase()
      .includes(controls.logsSearch.toLocaleLowerCase())
  );
  let blockedMessage: string | null = null;
  if (pod?.uid === null || pod === null) {
    blockedMessage =
      "Logs need the current observed Pod identity; access is not requested while it is unavailable.";
  } else if (staleLogs) {
    blockedMessage =
      "This Pod was replaced. The previous log stream is stale; close and reopen logs for the current Pod.";
  } else if (selected === undefined || selected.restarts === null) {
    blockedMessage =
      "Container identity is not fully observed. Logs are withheld until the restart count is available.";
  }
  return h.section
    .class("panel pod-diagnostics")
    .attrs({ "aria-label": "Diagnostics" })
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Diagnostics")),
      h.div.class("pod-log-viewer").children(
        h.div.class("pod-log-controls").children(
          h.h3.children("Container logs"),
          h.button
            .attrs({
              "aria-expanded": controls.logsOpen ? "true" : "false",
              type: "button",
            })
            .on("click", () => onLogChange({ open: !controls.logsOpen }))
            .children(controls.logsOpen ? "Close logs" : "Open logs")
        ),
        controls.logsOpen
          ? h.div.class("pod-log-session").children(
              containers.length === 0
                ? h.p
                    .attrs({ role: "status" })
                    .children(
                      "No observed containers are available for a log request."
                    )
                : h.div.class("pod-log-options").children(
                    h.label.children(
                      h.span.children("Container"),
                      h.select
                        .attrs({ "aria-label": "Log container" })
                        .value(selectedContainer)
                        .on("change", ({ value }) =>
                          onLogChange({ container: value })
                        )
                        .children(
                          ...containers.map((container) =>
                            h.option
                              .attrs({ value: container.name })
                              .children(container.name)
                          )
                        )
                    ),
                    h.label.children(
                      h.span.children("Log source"),
                      h.select
                        .attrs({ "aria-label": "Log source" })
                        .value(controls.logsPrevious ? "previous" : "current")
                        .on("change", ({ value }) =>
                          onLogChange({ previous: value === "previous" })
                        )
                        .children(
                          h.option
                            .attrs({ value: "current" })
                            .children("Current container"),
                          h.option
                            .attrs({ value: "previous" })
                            .children("Previous container")
                        )
                    ),
                    h.label.children(
                      h.span.children("Tail lines"),
                      h.select
                        .attrs({ "aria-label": "Tail lines" })
                        .value(String(controls.logsTailLines))
                        .on("change", ({ value }) => {
                          const count = Number(value);
                          return count === 50 || count === 100 || count === 200
                            ? onLogChange({ tailLines: count })
                            : undefined;
                        })
                        .children(
                          h.option.attrs({ value: "50" }).children("50"),
                          h.option.attrs({ value: "100" }).children("100"),
                          h.option.attrs({ value: "200" }).children("200")
                        )
                    ),
                    h.label.class("pod-log-search").children(
                      h.span.children("Search displayed lines"),
                      h.input
                        .attrs({
                          "aria-label": "Search displayed log lines",
                          type: "search",
                        })
                        .value(controls.logsSearch)
                        .on("input", ({ value }) =>
                          onLogChange({ search: value })
                        )
                    ),
                    h.button
                      .attrs({ type: "button" })
                      .on("click", () =>
                        onLogChange({ follow: !controls.logsFollow })
                      )
                      .children(
                        controls.logsFollow ? "Pause follow" : "Resume follow"
                      ),
                    h.button
                      .attrs({ type: "button" })
                      .on("click", () =>
                        onLogChange({
                          container: null,
                          follow: false,
                          open: false,
                          previous: false,
                          search: "",
                        })
                      )
                      .children("Clear logs and close")
                  ),
              h.p
                .attrs({
                  role: logStatusRole(
                    blockedMessage,
                    staleLogs,
                    logData,
                    AsyncResult.isFailure(logs)
                  ),
                })
                .children(
                  logStatusMessage(
                    logs,
                    logData,
                    blockedMessage,
                    visibleLines.length,
                    controls
                  )
                ),
              (logData?.status === "live" || logData?.status === "stale") &&
                !staleLogs
                ? h.pre
                    .attrs({ "aria-label": "Redacted container logs" })
                    .children(
                      ...visibleLines.map((line, index) =>
                        h.code
                          .key(`${line.at}-${index}`)
                          .children(
                            `${new Date(line.at).toISOString()} ${line.line}\n`
                          )
                      )
                    )
                : null
            )
          : h.p
              .attrs({ role: "note" })
              .children(
                "Logs open only on request and are not saved in the URL or browser storage."
              )
      ),
      pod === null
        ? h.p
            .attrs({ role: "status" })
            .children(
              "Container termination details are unavailable without a current Pod record."
            )
        : h.div
            .class("pod-diagnostic-list")
            .children(
              ...pod.containers.map((container) =>
                diagnosticContainer(h, "Container", container)
              ),
              ...pod.initContainers.map((container) =>
                diagnosticContainer(h, "Init container", container)
              )
            ),
      h.div.class("pod-warning-events").children(
        h.h3.children("Related Warning Events"),
        h.p
          .attrs({
            "aria-live": "polite",
            role: unavailable ? "alert" : "status",
          })
          .children(sourceMessage),
        h.p.children(observation),
        matching === null || matching.length === 0
          ? null
          : h.ul.children(
              ...matching.map((event) =>
                h.li
                  .key(event.uid)
                  .children(
                    h.strong.children(event.reason.slice(0, 120)),
                    ` · ${event.count === null ? "count unreported" : `${event.count} occurrences`}`,
                    ` · last observed ${event.lastObservedAt ?? "unavailable"}`
                  )
              )
            ),
        h.a
          .class("pod-events-link")
          .attrs({ href: eventHref })
          .children(
            pod?.uid === null || pod === null
              ? "Review Warning Events by Pod name"
              : "Open Warning Events for this Pod instance"
          )
      )
    );
};
