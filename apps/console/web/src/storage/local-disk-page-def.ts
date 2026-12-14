import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { GetLocalDiskInventory } from "./get-local-disk-inventory.ts";
import { rangeOf } from "./local-disk-projections.ts";

export const LocalDiskMessage = UiSchema.TaggedEnum({
  ChangedSort: { value: Schema.Literals(["growth", "label"]) },
  Hovered: { at: Schema.NullOr(Schema.Finite) },
  Selected: { id: Schema.String },
});

export const LocalDiskPageDef = Html.component({
  message: LocalDiskMessage,
  model: Schema.Struct({ hoverAt: Schema.NullOr(Schema.Finite) }),
  name: "LocalDiskPanel",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    inventory: {
      args: ({ props }) => ({ range: rangeOf(props.route) }),
      query: GetLocalDiskInventory,
    },
  },
});
