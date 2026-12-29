import { DateTime, Option } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { accessLost, field } from "./records-view.ts";
import {
  taskMutations,
  TasksClientLive,
  TasksRequest,
} from "./tasks-client.ts";
import { Message, Model } from "./tasks-model.ts";
import { TasksView } from "./tasks-view.ts";

import "./personal.css";

const load = TasksRequest.make({ operation: { kind: "list" } });
const readTask = (id: string) =>
  TasksRequest.make({ operation: { id, kind: "detail" } });
const canWrite = ({ busy, problem, tasks }: Model) =>
  !busy && tasks !== null && problem !== "conflict" && problem !== "failed";

const validDeadline = (deadline: string) =>
  !/^\d{4}-\d{2}-\d{2}$/u.test(deadline) ||
  Option.exists(
    DateTime.make(deadline),
    (date) => DateTime.formatIsoDateUtc(date) === deadline
  );

const PersonalTasks = Html.component({
  message: Message,
  model: Model,
  name: "PersonalTasksPage",
}).make({
  init: ($) =>
    $.set({
      action: {},
      busy: true,
      draft: {},
      draftKey: null,
      problem: null,
      selected: null,
      task: null,
      tasks: null,
    }).run(load),
  update: {
    ActionEdited: ($, { field: key, value }) =>
      $.evolve({ action: { ...$.model.action, [key]: value } }),
    Closed: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ action: {}, selected: null, task: null }),
    Created: ($) => {
      if (!canWrite($.model)) {
        return $.model;
      }
      const { draft } = $.model;
      const title = field(draft, "title");
      const deadline = field(draft, "deadline");
      if (!title || !validDeadline(deadline)) {
        return $.evolve({ problem: "invalid" });
      }
      const draftKey = $.model.draftKey ?? crypto.randomUUID();
      return $.evolve({ busy: true, draftKey, problem: null }).run(
        TasksRequest.make({
          operation: {
            created: true,
            kind: "write",
            mutation: taskMutations.create(
              title,
              deadline,
              field(draft, "summary"),
              draftKey
            ),
          },
        })
      );
    },
    DraftEdited: ($, { field: key, value }) =>
      $.evolve({ draft: { ...$.model.draft, [key]: value }, draftKey: null }),
    Failed: ($, { problem }) =>
      $.evolve(
        accessLost(problem)
          ? { busy: false, problem, selected: null, task: null, tasks: null }
          : { busy: false, problem }
      ),
    Inspected: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({
            action: {},
            busy: true,
            problem: null,
            selected: id,
            task: null,
          }).run(readTask(id)),
    Invalid: ($) => $.evolve({ problem: "invalid" }),
    Listed: ($, { tasks }) => {
      const { draftKey, selected } = $.model;
      const created =
        draftKey !== null &&
        tasks.some((task) => task.idempotencyKey === draftKey)
          ? { draft: {}, draftKey: null }
          : {};
      if (selected !== null && tasks.some((task) => task.id === selected)) {
        return $.evolve({ ...created, task: null, tasks }).run(
          readTask(selected)
        );
      }
      return $.evolve({
        ...created,
        busy: false,
        selected: null,
        task: null,
        tasks,
      });
    },
    Mutated: ($, { created }) =>
      $.evolve(created ? { draft: {}, draftKey: null } : { action: {} }).run(
        load
      ),
    MutationRequested: ($, { mutation }) =>
      canWrite($.model)
        ? $.evolve({ busy: true, problem: null }).run(
            TasksRequest.make({
              operation: { created: false, kind: "write", mutation },
            })
          )
        : $.model,
    Refreshed: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, problem: null }).run(load),
    TaskRead: ($, { task }) => $.evolve({ busy: false, task }),
  },
  view: (h, model) => TasksView(h, model, canWrite(model)),
});

export const PersonalTasksPage = PersonalTasks.pipe(
  Component.provide(TasksClientLive)
);
