import type { TimelineEvent } from "@homelab/api/events";
import type { Pod } from "@homelab/domain/pod";

// Event object names can be reused when a Pod is recreated. A UID is required
// before an Event can be presented as belonging to the current instance.
export const warningEventsForPod = (
  events: readonly TimelineEvent[],
  pod: Pod | null
): readonly TimelineEvent[] | null => {
  if (pod === null || pod.uid === null) {
    return null;
  }
  return events.filter(
    (event) =>
      event.type === "Warning" &&
      event.involvedKind.toLocaleLowerCase() === "pod" &&
      event.involvedName === pod.name &&
      event.involvedNamespace === pod.namespace &&
      event.involvedUid === pod.uid
  );
};
