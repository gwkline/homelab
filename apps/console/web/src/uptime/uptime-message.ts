import { UptimeWindow } from "@homelab/api/uptime";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Message = UiSchema.TaggedEnum({
  ClearedFilters: {},
  FocusedDay: { date: Schema.String, service: Schema.String },
  MovedDay: { date: Schema.String, service: Schema.String },
  SelectedStatus: { status: Schema.String },
  SelectedWindow: { days: UptimeWindow },
  ToggledInfrastructure: { checked: Schema.Boolean },
  UpdatedSearch: { value: Schema.String },
});
