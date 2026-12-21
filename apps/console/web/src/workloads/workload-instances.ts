import type { PodSummary } from "@homelab/domain/pod";

import { AppRoute } from "../registry/routes.ts";
import { containerState } from "./readiness.ts";
import type { Group } from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";

const describeInstance = (pod: PodSummary, kind: Group["kind"]) => {
  const state = containerState({ kind, pods: [pod] });
  const note = state.note === "Standalone" ? "" : state.note;
  const symptom =
    note &&
    pod.waitingReason === "CrashLoopBackOff" &&
    pod.restarts !== null &&
    pod.restarts > 0
      ? `Waiting to retry after ${pod.restarts} restart${pod.restarts === 1 ? "" : "s"}`
      : note;
  let priority = 3;
  if (pod.phase === "Failed" || note) {
    priority = 0;
  } else if (state.attention) {
    priority = 1;
  } else if (state.ready === undefined && pod.phase !== "Succeeded") {
    priority = 2;
  }
  return {
    label: pod.phase === "Failed" ? "Failed" : state.label,
    note: symptom,
    pod,
    priority,
  };
};

export const Instances = WorkloadsPageDef.fragment((h, group: Group) =>
  h.ul
    .class("app-instances")
    .attrs({ "aria-label": "Instances" })
    .children(
      ...group.pods
        .map((pod) => describeInstance(pod, group.kind))
        .toSorted(
          (a, b) =>
            a.priority - b.priority || a.pod.name.localeCompare(b.pod.name)
        )
        .map(({ pod, label, note }) => {
          const { name, namespace, nodeName, uid } = pod;
          return h.li.key(uid ?? `${namespace}/${name}`).children(
            h.div.class("instance-identity").children(
              h.a
                .attrs({
                  href: AppRoute.Pod.href({ params: { name, namespace } }),
                })
                .children(name),
              note ? h.span.class("instance-note").children(note) : null
            ),
            h.span.children(label),
            h.div.class("instance-links").children(
              nodeName
                ? h.a
                    .attrs({
                      href: AppRoute.Machine.href({
                        params: { name: nodeName },
                      }),
                    })
                    .children(nodeName)
                : null,
              uid
                ? h.a
                    .attrs({
                      "aria-label": `Activity for ${name}`,
                      href: AppRoute.Events.href({
                        search: {
                          involved: `Pod/${name}`,
                          objectNamespace: namespace,
                          objectUid: uid,
                        },
                      }),
                    })
                    .children("Activity")
                : null
            )
          );
        })
    )
);
