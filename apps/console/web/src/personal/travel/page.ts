// Manual trip review. The whole model lives in this tab: reloading forgets it,
// and no message here issues a request.
import { PageLayout } from "@homelab/design/PageLayout";
import { applyTravel } from "@homelab/domain/travel";
import { emptyTravel, TravelState } from "@homelab/domain/travel-schema";
import { Result, Schema } from "effect";
import { Html } from "effect/ui/html";

import { documents } from "./documents.ts";
import { checklist, tripForm } from "./forms.ts";
import { Message } from "./message.ts";
import { commitments } from "./review.ts";
import { rejectionText } from "./text.ts";

// The drafts an accepted command has consumed.
const Consumed = Schema.Struct({
  referenceId: Schema.optional(Schema.String),
  type: Schema.Literals(["AddItem", "AddReference", "ReviseReference"]),
});

const keptDrafts = (
  drafts: Readonly<Record<string, string>>,
  command: unknown
) => {
  const consumed = Schema.decodeUnknownOption(Consumed)(command);
  if (consumed._tag === "None") {
    return drafts;
  }
  const { referenceId, type } = consumed.value;
  const prefix = {
    AddItem: "item.",
    AddReference: "reference.",
    ReviseReference: `expiry.${referenceId}`,
  }[type];
  return Object.fromEntries(
    Object.entries(drafts).filter(([field]) => !field.startsWith(prefix))
  );
};

export const TravelPage = Html.component({
  message: Message,
  model: Schema.Struct({
    drafts: Schema.Record(Schema.String, Schema.String),
    notice: Schema.String,
    travel: TravelState,
  }),
  name: "TravelPage",
  props: Schema.Struct({}),
}).make({
  init: () => ({ drafts: {}, notice: "", travel: emptyTravel }),
  update: {
    Edited: ($, { field, value }) =>
      $.evolve({ drafts: { ...$.model.drafts, [field]: value } }),
    Ran: ($, { command }) =>
      Result.match(applyTravel($.model.travel, command), {
        onFailure: (reason) => $.evolve({ notice: rejectionText[reason] }),
        onSuccess: (travel) =>
          $.evolve({
            drafts: keptDrafts($.model.drafts, command),
            notice: "Saved in this tab only.",
            travel,
          }),
      }),
  },
  view: (h, model) =>
    PageLayout(h, {
      body: h.div
        .class("travel-body")
        .children(
          h.p
            .class("travel-note")
            .children(
              "Manual only. Everything stays in this tab and is gone when it closes or reloads. Nothing is booked, synced, invited or sent."
            ),
          h.p
            .class("travel-notice")
            .attrs({ "aria-live": "polite", role: "status" })
            .children(model.notice),
          tripForm(h, model),
          documents(h, model),
          checklist(h, model),
          commitments(h, model)
        ),
      layout: "detail",
      title: "Trip checklist",
    }),
});
