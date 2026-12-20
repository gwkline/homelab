// slop: one lazy Pod detail fragment keeps diagnostics controls and states together
import type { EventsWatch, TimelineEvent } from "@homelab/api/events";
import { podLogsRestricted } from "@homelab/api/pod-logs";
import type { PodLogsWatch } from "@homelab/api/pod-logs";
import type { Pod, PodTermination } from "@homelab/domain/pod";
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import type { PodLogChange, PodLogControls } from "./pod-detail-view.ts";
import { warningEventsForPod } from "./pod-diagnostics.ts";
import { PodLogViewer } from "./pod-log-view.ts";

const containerStateLabel = (container: Pod["containers"][number]) => {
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

const readyText = (ready: boolean | null) => {
  if (ready === null) {
    return "Readiness unavailable";
  }
  return ready ? "Ready" : "Not ready";
};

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
      h.div
        .class("pod-container-line")
        .children(
          h.h3.children(
            kind === "Container" ? container.name : `Init · ${container.name}`
          ),
          h.span.children(containerStateLabel(container)),
          h.span.children(readyText(container.ready)),
          h.span.children(`Restarts · ${container.restarts ?? "Unavailable"}`)
        ),
      h.details.children(
        h.summary.children("Image and history"),
        h.p.children(container.image),
        current === null
          ? null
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
    : "Live";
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
    return "No recent warnings for this pod.";
  }
  return `${matching.length} retained Warning Event${matching.length === 1 ? "" : "s"} for this pod.`;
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
  return h.section
    .class("pod-diagnostics")
    .attrs({ "aria-label": "Diagnostics" })
    .children(
      h.h2.children("Containers"),
      podLogsRestricted(pod?.namespace)
        ? h.p
            .attrs({ role: "note" })
            .children(
              "Console hides Photos logs because they can include filenames and account details."
            )
        : PodLogViewer(h, pod, logs, controls, onLogChange),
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
        h.h2.children("Warnings"),
        h.p
          .attrs({
            "aria-live": "polite",
            role: unavailable ? "alert" : "status",
          })
          .children(eventReading.state === "live" ? null : sourceMessage),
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
