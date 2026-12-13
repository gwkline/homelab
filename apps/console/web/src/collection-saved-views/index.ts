import { SavedFilters } from "@homelab/design/DataTable/SavedFilters";
import type { Html } from "effect/ui/html";

import type {
  CollectionPageScope,
  CollectionSavedView,
  StoredSavedView,
} from "./schema.ts";

export { CollectionSavedView } from "./schema.ts";

export interface SavedViewBarState {
  readonly feedback: string;
  readonly nameDraft: string;
  readonly savedViews: readonly StoredSavedView[];
  readonly selectedView: string;
}

export const SavedViewsBar = <M>(
  h: Html.H<M>,
  model: SavedViewBarState,
  scope: CollectionPageScope,
  messages: {
    readonly onName: (value: string) => M;
    readonly onOpen: M;
    readonly onPick: (value: string) => M;
    readonly onRemove: M;
    readonly onRename: M;
    readonly onSave: M;
  }
) =>
  SavedFilters(h, {
    feedback: model.feedback,
    name: model.nameDraft,
    onName: messages.onName,
    onOpen: messages.onOpen,
    onRemove: messages.onRemove,
    onRename: messages.onRename,
    onSave: messages.onSave,
    onSelected: messages.onPick,
    options: model.savedViews
      .filter((view) => view.scope === scope)
      .map((view) => ({ name: view.name, value: view.name })),
    selected: model.selectedView,
  });

export const queryFromSearch = (
  search: object
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(search).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );

export const mutateSavedViews = (
  scope: CollectionPageScope,
  views: readonly CollectionSavedView[],
  selected: string,
  nameDraft: string,
  action: "save" | "rename" | "remove",
  query: Readonly<Record<string, string>> = {}
): {
  readonly feedback: string;
  readonly selectedView: string;
  readonly views: readonly CollectionSavedView[];
  readonly changed: boolean;
} => {
  if (action === "remove") {
    return selected === ""
      ? {
          changed: false,
          feedback: "Choose a saved view to remove.",
          selectedView: selected,
          views,
        }
      : {
          changed: true,
          feedback: "Saved view removed.",
          selectedView: "",
          views: views.filter((view) => view.name !== selected),
        };
  }
  const name = nameDraft.trim();
  if (name === "") {
    return {
      changed: false,
      feedback: `Enter a name to ${action} this saved view.`,
      selectedView: selected,
      views,
    };
  }
  if (action === "rename") {
    const current = views.find((view) => view.name === selected);
    if (current === undefined) {
      return {
        changed: false,
        feedback: "Choose a saved view to rename.",
        selectedView: selected,
        views,
      };
    }
    if (
      views.some(
        (view) =>
          view.name !== selected &&
          view.name.toLocaleLowerCase() === name.toLocaleLowerCase()
      )
    ) {
      return {
        changed: false,
        feedback:
          "A saved view with that name already exists in this collection.",
        selectedView: selected,
        views,
      };
    }
    return {
      changed: true,
      feedback: "Saved view renamed.",
      selectedView: name,
      views: views.map((view) =>
        view.name === selected ? { ...view, name } : view
      ),
    };
  }
  if (
    views.some(
      (view) => view.name.toLocaleLowerCase() === name.toLocaleLowerCase()
    )
  ) {
    return {
      changed: false,
      feedback:
        "A saved view with that name already exists in this collection.",
      selectedView: selected,
      views,
    };
  }
  return {
    changed: true,
    feedback: "View saved on this device.",
    selectedView: name,
    views: [...views, { name, query, scope }],
  };
};
