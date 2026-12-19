import type { PodLogsWatch } from "@homelab/api/pod-logs";
import type { Pod } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { PodLogChange, PodLogControls } from "./pod-detail-view.ts";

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

const renderLogOptions = <M>(
  h: Html.H<M>,
  containers: readonly Pod["containers"][number][],
  selectedContainer: string,
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) =>
  h.div.class("pod-log-options").children(
    h.label.children(
      h.span.children("Container"),
      h.select
        .attrs({ "aria-label": "Log container" })
        .value(selectedContainer)
        .on("change", ({ value }) => onLogChange({ container: value }))
        .children(
          ...containers.map((container) =>
            h.option.attrs({ value: container.name }).children(container.name)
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
          h.option.attrs({ value: "current" }).children("Current container"),
          h.option.attrs({ value: "previous" }).children("Previous container")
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
        .attrs({ "aria-label": "Search displayed log lines", type: "search" })
        .value(controls.logsSearch)
        .on("input", ({ value }) => onLogChange({ search: value }))
    ),
    h.button
      .class("button", "button-ghost", "button-sm")
      .attrs({ type: "button" })
      .on("click", () => onLogChange({ follow: !controls.logsFollow }))
      .children(controls.logsFollow ? "Pause follow" : "Resume follow"),
    h.button
      .class("button", "button-ghost", "button-sm")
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
  );

const renderLogOutcome = <M>(
  h: Html.H<M>,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  logData: PodLogsWatch | null,
  blockedMessage: string | null,
  staleLogs: boolean,
  visibleLines: readonly PodLogsWatch["lines"][number][],
  controls: PodLogControls
) =>
  h.div.children(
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
    (logData?.status === "live" || logData?.status === "stale") && !staleLogs
      ? h.pre
          .attrs({ "aria-label": "Redacted container logs", tabindex: "0" })
          .children(
            ...visibleLines.map((line, index) =>
              h.code
                .key(`${line.at}-${index}`)
                .children(`${new Date(line.at).toISOString()} ${line.line}\n`)
            )
          )
      : null
  );

const renderLogSession = <M>(
  h: Html.H<M>,
  containers: readonly Pod["containers"][number][],
  selectedContainer: string,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  logData: PodLogsWatch | null,
  blockedMessage: string | null,
  staleLogs: boolean,
  visibleLines: readonly PodLogsWatch["lines"][number][],
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) =>
  controls.logsOpen
    ? h.div
        .class("pod-log-session")
        .children(
          containers.length === 0
            ? h.p
                .attrs({ role: "status" })
                .children(
                  "No observed containers are available for a log request."
                )
            : renderLogOptions(
                h,
                containers,
                selectedContainer,
                controls,
                onLogChange
              ),
          renderLogOutcome(
            h,
            logs,
            logData,
            blockedMessage,
            staleLogs,
            visibleLines,
            controls
          )
        )
    : h.p
        .attrs({ role: "note" })
        .children(
          "Logs open only on request and are not saved in the URL or browser storage."
        );

const podContainers = (pod: Pod | null) =>
  pod === null ? [] : [...pod.containers, ...pod.initContainers];

const staleLogIdentity = (
  logData: PodLogsWatch | null,
  pod: Pod | null,
  selected: Pod["containers"][number] | undefined
): boolean =>
  logData !== null &&
  (logData.podUid !== pod?.uid ||
    selected?.restarts !== logData.containerRestarts);

const filterLogLines = (
  logData: PodLogsWatch | null,
  search: string
): readonly PodLogsWatch["lines"][number][] =>
  (logData?.lines ?? []).filter((line) =>
    line.line.toLocaleLowerCase().includes(search.toLocaleLowerCase())
  );

const blockedLogMessage = (
  pod: Pod | null,
  selected: Pod["containers"][number] | undefined,
  staleLogs: boolean
): string | null => {
  if (pod?.uid === null || pod === null) {
    return "Logs need the current observed Pod identity; access is not requested while it is unavailable.";
  }
  if (staleLogs) {
    return "This Pod was replaced. The previous log stream is stale; close and reopen logs for the current Pod.";
  }
  if (selected === undefined || selected.restarts === null) {
    return "Container identity is not fully observed. Logs are withheld until the restart count is available.";
  }
  return null;
};

export const PodLogViewer = <M>(
  h: Html.H<M>,
  pod: Pod | null,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) => {
  const logData = AsyncResult.isSuccess(logs) ? logs.value : null;
  const containers = podContainers(pod);
  const selectedContainer = controls.logsContainer ?? containers[0]?.name ?? "";
  const selected = containers.find(
    (container) => container.name === selectedContainer
  );
  const staleLogs = staleLogIdentity(logData, pod, selected);
  const visibleLines = filterLogLines(logData, controls.logsSearch);
  const blockedMessage = blockedLogMessage(pod, selected, staleLogs);
  return h.div.class("pod-log-viewer").children(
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
    renderLogSession(
      h,
      containers,
      selectedContainer,
      logs,
      logData,
      blockedMessage,
      staleLogs,
      visibleLines,
      controls,
      onLogChange
    )
  );
};
