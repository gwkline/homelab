import type { TravelState } from "@homelab/domain/travel-schema";
import type { Html } from "effect/ui/html";

import { Message } from "./message.ts";

export interface TravelModel {
  readonly drafts: Readonly<Record<string, string>>;
  readonly travel: TravelState;
}

export type View = Html.H<Message>;

export const draft = (model: TravelModel, field: string, fallback = "") =>
  model.drafts[field] ?? fallback;

export const run = (model: TravelModel, command: Record<string, unknown>) =>
  Message.Ran({
    command: {
      ...command,
      expectedRevision: model.travel.revision,
      scope: "manual",
    },
  });

export const edit = (field: string) => (value: string) =>
  Message.Edited({ field, value });

interface FieldOptions {
  readonly field: string;
  readonly label: string;
  readonly value: string;
}

export const dateField = (
  h: View,
  type: "date" | "datetime-local",
  { field, label, value }: FieldOptions
) =>
  h.div.class("field").children(
    h.label.attr("for", field).class("field-label").children(label),
    // ui-field: TextField is text only; travel dates need the native pickers.
    h.input
      .attrs({ id: field, type })
      .value(value)
      .class("travel-control")
      .on("input", (event) => edit(field)(event.value))
  );

export const choice = (
  h: View,
  { field, label, value }: FieldOptions,
  options: readonly (readonly [value: string, label: string])[]
) =>
  h.div.class("field").children(
    h.label.attr("for", field).class("field-label").children(label),
    // ui-field: A native picker stays usable with hundreds of zones on phones.
    h.select
      .attrs({ "aria-label": label, id: field })
      .value(value)
      .class("travel-control")
      .on("change", (event) => edit(field)(event.value))
      .children(
        options.map(([option, text]) =>
          h.option.key(option).attr("value", option).children(text)
        )
      )
  );
