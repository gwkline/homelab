import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { Inspector, PageLayout } from "@homelab/design/PageLayout";
import { Panel } from "@homelab/design/Panel";
import type { PersonalTask } from "@homelab/personal-tasks/types";
import type { Html } from "effect/ui/html";

import { PersonalSections } from "./personal-sections.ts";
import { RecordForm, RecordNotice, RecordProgress } from "./records-view.ts";
import { taskMutations } from "./tasks-client.ts";
import { TaskDetail, taskStatus } from "./tasks-detail-view.ts";
import { Message } from "./tasks-model.ts";
import type { Model } from "./tasks-model.ts";

type H = Html.H<Message>;
const selectedTrigger = (h: H, id: string) => h.id(`task-${id}`);
const editDraft = (key: string, value: string) =>
  Message.DraftEdited({ field: key, value });

const TaskList = (h: H, tasks: readonly PersonalTask[], busy: boolean) =>
  tasks.length === 0
    ? EmptyState(h, {
        icon: "layoutDashboard",
        reason: "No personal tasks yet",
      })
    : Panel(h, {
        children: h.ul.class("personal-items").children(
          tasks.map((task) =>
            h.li
              .key(task.id)
              .class("personal-item")
              .children(
                h.div.class("personal-actions").children(
                  Button(h, {
                    disabled: busy,
                    label: task.title,
                    onClick: Message.Inspected({ id: task.id }),
                    size: "sm",
                  }).attr("id", selectedTrigger(h, task.id)),
                  taskStatus(h, task.state),
                  task.deadline === null
                    ? null
                    : h.span.class("personal-meta").children(task.deadline)
                )
              )
          )
        ),
        title: `Tasks (${tasks.length})`,
      });

export const TasksView = (h: H, model: Model, canWrite: boolean) => {
  const { busy, draft, problem, selected, task, tasks } = model;
  return PageLayout(h, {
    actions: h.div.class("personal-actions").children(
      Button(h, {
        disabled: busy,
        label: "Refresh tasks",
        onClick: Message.Refreshed(),
      }),
      tasks === null
        ? null
        : Button(h, {
            disabled: !canWrite,
            label: "Recover expired claims",
            onClick: Message.MutationRequested({
              mutation: taskMutations.recover,
            }),
          })
    ),
    body: h.div.class("personal-desk").children(
      h.p
        .class("personal-meta")
        .children("Manual tasks · claims do not start an automated run"),
      tasks === null ? null : TaskList(h, tasks, busy),
      tasks === null
        ? null
        : Panel(h, {
            children: RecordForm(h, {
              busy: !canWrite,
              fields: [
                ["title", "Title"],
                [
                  "deadline",
                  "Deadline (optional, YYYY-MM-DD or ISO timestamp)",
                ],
                ["summary", "Commitment proposal (optional)"],
              ],
              label: "Create task",
              onEdit: editDraft,
              onSubmit: () => Message.Created(),
              values: draft,
            }),
            title: "New task",
          })
    ),
    layout: "inspector",
    notice: h.div.children(
      RecordNotice(h, problem),
      busy ? RecordProgress(h, "Updating tasks…") : null
    ),
    supporting:
      selected === null
        ? null
        : Inspector(h, {
            body:
              task === null
                ? h.p.children(
                    busy
                      ? "Loading task details…"
                      : "Task details are not available."
                  )
                : TaskDetail(h, task, model, canWrite),
            onClose: () => Message.Closed(),
            returnTo: selectedTrigger(h, selected),
            title: task?.title ?? "Task details",
          }),
    title: "Personal tasks",
    toolbar: PersonalSections(h, "PersonalTasks"),
  });
};
