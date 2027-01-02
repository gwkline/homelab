import { Button } from "@homelab/design/Button";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import type { Problem } from "./records-client.ts";

export const Fields = Schema.Record(Schema.String, Schema.String);
export type Fields = typeof Fields.Type;
export const field = (fields: Fields, key: string) => fields[key]?.trim() ?? "";
export const FieldEdit = { field: Schema.String, value: Schema.String };
export const words = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");

const problemText = {
  conflict:
    "The record changed or this action is no longer allowed. Refresh and review it before retrying.",
  denied: "Only the configured Personal owner can access this page.",
  failed: "The request could not be confirmed. Refresh before trying again.",
  invalid:
    "The request was not accepted. Check the required fields and formats.",
  missing: "This record is no longer available. Refresh the list.",
  unavailable:
    "This Personal feature is disabled or its storage is unavailable.",
};

export const accessLost = (problem: Problem) =>
  problem === "denied" || problem === "unavailable";

export const RecordNotice = <M>(h: Html.H<M>, problem: Problem | null) =>
  problem === null
    ? null
    : InlineAlert(h, {
        kind: accessLost(problem) || problem === "conflict" ? "warn" : "danger",
        reason: problemText[problem],
        role: "alert",
      });

export const RecordProgress = <M>(h: Html.H<M>, text: string) =>
  h.p.attr("role", "status").children(text);

export type FieldSpec = readonly [key: string, label: string];

export const RecordForm = <M>(
  h: Html.H<M>,
  options: {
    readonly busy: boolean;
    readonly choices?: Input<M>;
    readonly fields: readonly FieldSpec[];
    readonly label: string;
    readonly onEdit: (field: string, value: string) => M;
    readonly onSubmit: () => M;
    readonly values: Fields;
  }
) =>
  h.form
    .class("personal-form")
    .attrs({ "aria-label": options.label, autocomplete: "off" })
    .on("submit", options.onSubmit, { preventDefault: true })
    .children(
      h.div.class("personal-fields").children(
        options.choices,
        options.fields.map(([key, label]) =>
          TextField(h, {
            disabled: options.busy,
            id: h.id(`${options.label}-${key}`.replaceAll(" ", "-")),
            label,
            onUpdate: (value) => options.onEdit(key, value),
            value: options.values[key] ?? "",
          })
        )
      ),
      h.div.class("personal-actions").children(
        Button(h, {
          disabled: options.busy,
          label: options.label,
          type: "submit",
        })
      )
    );
