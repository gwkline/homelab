import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SavedViewsBar, mutateSavedViews, queryFromSearch } from "./index.ts";
import {
  SavedViewMessages,
  StoredSavedView,
  decodeSavedViewsJson,
  scopedViews,
} from "./schema.ts";
import type { CollectionPageScope } from "./schema.ts";
import {
  WriteCollectionSavedViewsCommand,
  CollectionSavedViewsLayer,
} from "./storage.ts";

const Messages = UiSchema.TaggedEnum({
  ...SavedViewMessages,
});

const App = Html.component({
  message: Messages,
  model: Schema.Struct({
    feedback: Schema.String,
    nameDraft: Schema.String,
    savedViews: Schema.Array(StoredSavedView),
    selectedView: Schema.String,
  }),
  name: "CollectionSavedViews",
  props: Schema.Struct({
    scope: Schema.NullOr(
      Schema.Literals([
        "events",
        "issues",
        "namespaces",
        "pods",
        "services",
        "storage",
        "workloads",
      ])
    ),
    search: Schema.Record(Schema.String, Schema.String),
  }),
});

const AppNoDeps = App.make({
  init: () => ({
    feedback: "",
    nameDraft: "",
    savedViews: (() => {
      // slop: the browser adapter catches disabled Web Storage before component state.
      try {
        return decodeSavedViewsJson(
          localStorage.getItem("console.saved-filters.v1")
        );
      } catch {
        return [];
      }
    })(),
    selectedView: "",
  }),
  update: {
    ...SavedViewMessages,
    OpenSavedView: ($) => {
      const { scope } = $.props;
      if (scope === null) {
        return $.evolve({ feedback: "Choose a saved view to open." });
      }
      const saved = scopedViews($.model.savedViews, scope).find(
        (view) => view.name === $.model.selectedView
      );
      if (saved === undefined) {
        return $.evolve({ feedback: "Choose a saved view to open." });
      }
      const target = new URL(globalThis.location.href);
      target.search = new URLSearchParams(saved.query).toString();
      globalThis.history.pushState(null, "", target);
      globalThis.dispatchEvent(new PopStateEvent("popstate"));
      return $.evolve({ feedback: "" });
    },
    PickedSavedView: ($, { value }) =>
      $.evolve({
        feedback: "",
        nameDraft:
          scopedViews($.model.savedViews, $.props.scope ?? "events").find(
            (view) => view.name === value
          )?.name ?? "",
        selectedView: value,
      }),
    RemoveSavedView: ($) => {
      const { scope } = $.props;
      if (scope === null) {
        return $.model;
      }
      const result = mutateSavedViews(
        scope,
        scopedViews($.model.savedViews, scope),
        $.model.selectedView,
        $.model.nameDraft,
        "remove"
      );
      if (!result.changed) {
        return $.evolve({ feedback: result.feedback });
      }
      return $.run(
        WriteCollectionSavedViewsCommand.make({
          scope,
          views: result.views,
        }).pipe(
          Command.map((written) =>
            written
              ? Messages.SavedViewsStored({
                  feedback: result.feedback,
                  savedViews: result.views,
                  scope,
                  selectedView: result.selectedView,
                })
              : Messages.SavedViewsStoreFailed()
          )
        )
      );
    },
    RenameSavedView: ($) => {
      const { scope } = $.props;
      if (scope === null) {
        return $.model;
      }
      const result = mutateSavedViews(
        scope,
        scopedViews($.model.savedViews, scope),
        $.model.selectedView,
        $.model.nameDraft,
        "rename"
      );
      if (!result.changed) {
        return $.evolve({ feedback: result.feedback });
      }
      return $.run(
        WriteCollectionSavedViewsCommand.make({
          scope,
          views: result.views,
        }).pipe(
          Command.map((written) =>
            written
              ? Messages.SavedViewsStored({
                  feedback: result.feedback,
                  savedViews: result.views,
                  scope,
                  selectedView: result.selectedView,
                })
              : Messages.SavedViewsStoreFailed()
          )
        )
      );
    },
    SaveCurrentSavedView: ($) => {
      const { scope } = $.props;
      if (scope === null) {
        return $.model;
      }
      const result = mutateSavedViews(
        scope,
        scopedViews($.model.savedViews, scope),
        $.model.selectedView,
        $.model.nameDraft,
        "save",
        $.props.search
      );
      if (!result.changed) {
        return $.evolve({ feedback: result.feedback });
      }
      return $.run(
        WriteCollectionSavedViewsCommand.make({
          scope,
          views: result.views,
        }).pipe(
          Command.map((written) =>
            written
              ? Messages.SavedViewsStored({
                  feedback: result.feedback,
                  savedViews: result.views,
                  scope,
                  selectedView: result.selectedView,
                })
              : Messages.SavedViewsStoreFailed()
          )
        )
      );
    },
    SavedViewsStoreFailed: ($) =>
      $.evolve({
        feedback: "Saved views could not be written to browser storage.",
      }),
    SavedViewsStored: ($, { feedback, savedViews, scope, selectedView }) =>
      $.evolve({
        feedback,
        savedViews: [
          ...$.model.savedViews.filter((view) => view.scope !== scope),
          ...savedViews,
        ],
        selectedView,
      }),
    UpdatedSavedViewName: ($, { value }) =>
      $.evolve({ feedback: "", nameDraft: value }),
  },
  view: (h, model) => {
    const { scope } = h.props;
    if (scope === null) {
      return h.span.attrs({ "aria-hidden": "true", hidden: "" });
    }
    return h.details
      .attrs({ "aria-label": "Saved views" })
      .class("collection-toolbar-disclosure", "collection-saved-views")
      .children(
        h.summary.children("Saved views"),
        h.div.class("collection-toolbar-panel").children(
          SavedViewsBar(h, model, scope, {
            onName: (value) => Messages.UpdatedSavedViewName({ value }),
            onOpen: Messages.OpenSavedView(),
            onPick: (value) => Messages.PickedSavedView({ value }),
            onRemove: Messages.RemoveSavedView(),
            onRename: Messages.RenameSavedView(),
            onSave: Messages.SaveCurrentSavedView(),
          })
        )
      );
  },
});

const CollectionSavedViews = AppNoDeps.pipe(
  Component.provide([CollectionSavedViewsLayer])
);

export const savedViewsChild = (
  scope: CollectionPageScope | null,
  search: object
) =>
  Component.child(CollectionSavedViews, {
    key: scope ?? "detail",
    props: { scope, search: queryFromSearch(search) },
  });
