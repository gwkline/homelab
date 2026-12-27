import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { TextField } from "@homelab/design/TextField";
import { expiryStatus } from "@homelab/domain/travel-dates";
import type { DocumentReference } from "@homelab/domain/travel-schema";

import { dateField, draft, edit, run } from "./fields.ts";
import type { TravelModel, View } from "./fields.ts";
import { expiryText } from "./text.ts";

const row = (h: View, model: TravelModel, reference: DocumentReference) => {
  const field = `expiry.${reference.id}`;
  const expiry = draft(model, field, reference.expiresOn ?? "");
  const status = reference.revoked
    ? "Revoked"
    : expiryText[expiryStatus(model.travel.trip, reference.expiresOn)];
  return h.li.key(reference.id).children(
    h.code.children(reference.ref),
    h.span.children(
      `Version ${reference.version} · Expiry ${reference.expiresOn ?? "none"} · ${status}`
    ),
    reference.revoked
      ? null
      : [
          dateField(h, "date", {
            field,
            label: `New expiry for ${reference.ref}`,
            value: expiry,
          }),
          h.div.class("travel-actions").children(
            Button(h, {
              label: `Update expiry: ${reference.ref}`,
              onClick: run(model, {
                expiresOn: expiry || null,
                referenceId: reference.id,
                type: "ReviseReference",
              }),
            }),
            Button(h, {
              label: `Revoke: ${reference.ref}`,
              onClick: run(model, {
                referenceId: reference.id,
                type: "RevokeReference",
              }),
              variant: "danger",
            })
          ),
        ]
  );
};

export const documents = (h: View, model: TravelModel) => {
  const group = draft(model, "reference.group");
  const ref = draft(model, "reference.ref");
  const expires = draft(model, "reference.expires");
  const { references } = model.travel;
  const groups = [...new Set(references.map((reference) => reference.group))];
  return h.section.attr("aria-label", "Document references").children(
    h.h2.children("Document references"),
    references.length === 0
      ? EmptyState(h, {
          icon: "inbox",
          reason:
            "No document references. Record a code that points to a document you keep elsewhere.",
        })
      : groups.map((name) =>
          h.div
            .key(name)
            .children(
              h.h3.children(name),
              h.ul
                .class("travel-list")
                .children(
                  references
                    .filter((reference) => reference.group === name)
                    .map((reference) => row(h, model, reference))
                )
            )
        ),
    h.form
      .class("travel-form")
      .on(
        "submit",
        () =>
          run(model, {
            expiresOn: expires || null,
            group,
            ref,
            type: "AddReference",
          }),
        { preventDefault: true }
      )
      .children(
        TextField(h, {
          id: "reference.group",
          label: "Group",
          onUpdate: edit("reference.group"),
          value: group,
        }),
        TextField(h, {
          id: "reference.ref",
          label: "Reference code (never a number, scan or file)",
          onUpdate: edit("reference.ref"),
          placeholder: "doc:passport-a",
          value: ref,
        }),
        dateField(h, "date", {
          field: "reference.expires",
          label: "Expires on (optional)",
          value: expires,
        }),
        Button(h, { label: "Add reference", type: "submit" })
      )
  );
};
