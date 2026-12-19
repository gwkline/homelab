import { Inspector } from "@homelab/design/PageLayout";

import { AppRoute } from "../registry/routes.ts";
import { issueSummaryOf } from "./issues-data.ts";
import type { PodIssue } from "./issues-data.ts";
import { IssuesPageDef } from "./issues-page-def.ts";

export const issueId = ({ pod }: PodIssue) =>
  pod.uid ?? `${pod.namespace}/${pod.name}`;
export const IssueInspector = IssuesPageDef.fragment((h, issue: PodIssue) => {
  const { pod } = issue;
  return Inspector(h, {
    body: h.div.class("issue-evidence").children(
      h.p.children(issueSummaryOf(issue)),
      h.dl.children(
        ...[
          ["Namespace", pod.namespace],
          ["Machine", pod.nodeName ?? "Not assigned"],
          [
            "Containers ready",
            pod.readyContainers === null || !pod.totalContainers
              ? "Not reported"
              : `${pod.readyContainers} of ${pod.totalContainers}`,
          ],
          ["Phase", pod.phase],
          ["Waiting reason", pod.waitingReason ?? "None reported"],
          ["Restarts observed", String(pod.restarts ?? "Not reported")],
        ].map(([label, value]) =>
          h.div.children(h.dt.children(label), h.dd.children(value))
        )
      ),
      h.a
        .attrs({
          href: AppRoute.Pod.href({
            params: { name: pod.name, namespace: pod.namespace },
          }),
        })
        .children("Open instance diagnostics"),
      h.a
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
        .children("Related activity")
    ),
    onClose: () => ({ _tag: "Inspect" as const, selected: undefined }),
    returnTo: `issue-${issueId(issue)}`,
    title: pod.name,
  }).key(issueId(issue));
});
