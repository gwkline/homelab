import type { EventsWatch, TimelineEvent } from "@homelab/api/events";
import type { Pod, PodTermination } from "@homelab/domain/pod";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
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

export const PodDiagnostics = <M>(
  h: Html.H<M>,
  pod: Pod | null,
  eventReading: Reading<EventsWatch>,
  namespace: string,
  name: string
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
    .class("panel pod-diagnostics")
    .attrs({ "aria-label": "Diagnostics" })
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Diagnostics")),
      h.p
        .class("pod-log-unavailable")
        .attrs({ role: "note" })
        .children(
          "Container logs are unavailable in Console because no approved log source is connected."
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
