import { Inspector } from "@homelab/design/PageLayout";

import { AppRoute } from "../registry/routes.ts";
import { issueSummaryOf, reasonOf } from "./issues-data.ts";
import type { PodIssue } from "./issues-data.ts";
import { IssuesPageDef } from "./issues-page-def.ts";

const guidance = {
  failed: "Check the exit code and reason in diagnostics.",
  image: "Check activity for download errors and retry attempts.",
  machine:
    "Check activity for warnings about assigning this instance to a machine.",
  readiness:
    "Open diagnostics to see which containers are still starting or failing readiness checks.",
  restarting:
    "Check the previous exit code and reason in diagnostics to see why the container stopped.",
  startup: "Check activity for configuration or startup errors.",
};

export const issueId = ({ pod }: PodIssue) =>
  pod.uid ?? `${pod.namespace}/${pod.name}`;
export const IssueInspector = IssuesPageDef.fragment((h, issue: PodIssue) => {
  const { pod } = issue;
  const reason = reasonOf(issue);
  const activityFirst =
    reason === "image" || reason === "machine" || reason === "startup";
  const diagnostics = h.a
    .class("button", "button-secondary", "button-sm")
    .attrs({
      href: AppRoute.Pod.href({
        params: { name: pod.name, namespace: pod.namespace },
      }),
    })
    .children("Open instance diagnostics");
  const activity = h.a
    .class("button", "button-secondary", "button-sm")
    .attrs({
      "aria-label": `Related activity for ${pod.namespace}/${pod.name}`,
      href: AppRoute.Events.href({
        search: {
          involved: `Pod/${pod.name}`,
          objectNamespace: pod.namespace,
          objectUid: pod.uid ?? undefined,
        },
      }),
    })
    .children("Related activity");
  return Inspector(h, {
    body: h.div.class("issue-evidence").children(
      h.strong.children(issueSummaryOf(issue)),
      h.p.children(guidance[reason]),
      h.div
        .class("issue-actions")
        .children(
          activityFirst ? activity : diagnostics,
          activityFirst ? diagnostics : activity
        ),
      h.dl.children(
        h.div.children(
          h.dt.children("Namespace"),
          h.dd.children(
            h.a
              .attrs({
                href: AppRoute.Namespace.href({
                  params: { namespace: pod.namespace },
                }),
              })
              .children(pod.namespace)
          )
        ),
        h.div.children(
          h.dt.children("Machine"),
          h.dd.children(
            pod.nodeName
              ? h.a
                  .attrs({
                    href: AppRoute.Machine.href({
                      params: { name: pod.nodeName },
                    }),
                  })
                  .children(pod.nodeName)
              : "Not assigned"
          )
        ),
        reason === "readiness"
          ? null
          : h.div.children(
              h.dt.children("Containers ready"),
              h.dd.children(
                pod.readyContainers === null || !pod.totalContainers
                  ? "Not reported"
                  : `${pod.readyContainers} of ${pod.totalContainers}`
              )
            ),
        h.div.children(
          h.dt.children("Restarts observed"),
          h.dd.children(String(pod.restarts ?? "Not reported"))
        )
      ),
      h.details.children(
        h.summary.children("Technical details"),
        h.dl.children(
          h.div.children(h.dt.children("Phase"), h.dd.children(pod.phase)),
          h.div.children(
            h.dt.children("Waiting reason"),
            h.dd.children(pod.waitingReason ?? "None reported")
          )
        )
      )
    ),
    onClose: () => ({ _tag: "Inspect" as const, selected: undefined }),
    returnTo: `issue-${issueId(issue)}`,
    title: pod.name,
  }).key(issueId(issue));
});
