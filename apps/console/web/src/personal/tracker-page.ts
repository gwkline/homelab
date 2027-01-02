import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { accessLost } from "./records-view.ts";
import {
  TrackerClientLive,
  trackerMutations,
  TrackerRequest,
} from "./tracker-client.ts";
import { initialAction, trackerDraft } from "./tracker-forms.ts";
import { Message, Model } from "./tracker-model.ts";
import { TrackerView } from "./tracker-view.ts";

import "./personal.css";

const load = TrackerRequest.make({ operation: { kind: "read" } });
const canWrite = ({ busy, data, problem }: Model) =>
  !busy && data !== null && problem !== "conflict" && problem !== "failed";

const PersonalTracker = Html.component({
  message: Message,
  model: Model,
  name: "PersonalTrackerPage",
}).make({
  init: ($) =>
    $.set({
      action: {},
      busy: true,
      confirmingClose: false,
      data: null,
      draft: {},
      draftKey: null,
      kind: "renewal",
      problem: null,
      selected: null,
    }).run(load),
  update: {
    ActionEdited: ($, { field, value }) =>
      $.evolve({ action: { ...$.model.action, [field]: value } }),
    CloseToggled: ($) =>
      $.evolve({ confirmingClose: !$.model.confirmingClose }),
    Closed: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ action: {}, confirmingClose: false, selected: null }),
    Created: ($) => {
      if (!canWrite($.model)) {
        return $.model;
      }
      const { draft, kind } = $.model;
      const draftKey = $.model.draftKey ?? crypto.randomUUID();
      const item = trackerDraft(kind, draft, draftKey);
      return item === null
        ? $.evolve({ problem: "invalid" })
        : $.evolve({ busy: true, draftKey, problem: null }).run(
            TrackerRequest.make({
              operation: {
                created: true,
                kind: "write",
                mutation: trackerMutations.create(item),
              },
            })
          );
    },
    DraftEdited: ($, { field, value }) =>
      $.evolve({ draft: { ...$.model.draft, [field]: value }, draftKey: null }),
    Failed: ($, { problem }) =>
      $.evolve(
        accessLost(problem)
          ? { busy: false, data: null, problem, selected: null }
          : { busy: false, problem }
      ),
    Inspected: ($, { id }) => {
      const item = $.model.data?.items.find((candidate) => candidate.id === id);
      return $.model.busy || item === undefined
        ? $.model
        : $.evolve({
            action: initialAction(item),
            confirmingClose: false,
            selected: id,
          });
    },
    Invalid: ($) => $.evolve({ problem: "invalid" }),
    KindPicked: ($, { kind }) =>
      kind === $.model.kind
        ? $.model
        : $.evolve({
            draft: {
              evidence: $.model.draft.evidence ?? "",
              title: $.model.draft.title ?? "",
            },
            draftKey: null,
            kind,
          }),
    Loaded: ($, { data }) => {
      const item = data.items.find(
        (candidate) => candidate.id === $.model.selected
      );
      const { draftKey } = $.model;
      const created =
        draftKey !== null &&
        data.items.some(({ details }) => details.dedupeKey === draftKey)
          ? { draft: {}, draftKey: null }
          : {};
      return $.evolve({
        ...created,
        action: item === undefined ? {} : initialAction(item),
        busy: false,
        confirmingClose: false,
        data,
        selected: item?.id ?? null,
      });
    },
    Mutated: ($, { created }) =>
      $.evolve(
        created ? { draft: {}, draftKey: null } : { confirmingClose: false }
      ).run(load),
    MutationRequested: ($, { mutation }) =>
      canWrite($.model)
        ? $.evolve({ busy: true, problem: null }).run(
            TrackerRequest.make({
              operation: { created: false, kind: "write", mutation },
            })
          )
        : $.model,
    Refreshed: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, problem: null }).run(load),
  },
  view: (h, model) => TrackerView(h, model, canWrite(model)),
});

export const PersonalTrackerPage = PersonalTracker.pipe(
  Component.provide(TrackerClientLive)
);
