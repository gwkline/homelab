import { UptimeWindow } from "@homelab/api/uptime";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { UptimeSort } from "./uptime-route.ts";

export const Message = UiSchema.TaggedEnum({
  ClearedFilters: {},
  FocusedDay: { date: Schema.String, service: Schema.String },
  MovedDay: { date: Schema.String, service: Schema.String },
  SelectedSort: { sort: Schema.optionalKey(UptimeSort) },
  SelectedStatus: { status: Schema.String },
  SelectedWindow: { days: UptimeWindow },
  ToggledHistory: { checked: Schema.Boolean },
  ToggledInfrastructure: { checked: Schema.Boolean },
  ToggledService: { service: Schema.String },
  UpdatedSearch: { value: Schema.String },
});
