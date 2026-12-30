import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { Panel } from "@homelab/design/Panel";
import { StatusBadge } from "@homelab/design/Status";
import { TextField } from "@homelab/design/TextField";
import { Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  PanelState,
  panelNotice,
  readPrivate,
  sendPrivate,
} from "./panel-request.ts";

const freshness = {
  lagMs: Schema.NullOr(Schema.Finite),
  lastVerifiedSyncAt: Schema.NullOr(Schema.String),
  status: Schema.Literals(["fresh", "stale", "empty", "unavailable"]),
};
const Hit = Schema.Struct({
  citation: Schema.Struct({
    chunkId: Schema.String,
    endLine: Schema.Int,
    recordId: Schema.String,
    revision: Schema.String,
    sourceId: Schema.String,
    startLine: Schema.Int,
    versionId: Schema.String,
  }),
  text: Schema.String,
});
const Status = Schema.Struct({ ...freshness, optedOut: Schema.Boolean });
const Results = Schema.Struct({ ...freshness, hits: Schema.Array(Hit) });
const Data = Schema.Union([Status, Results]);
const Reading = Schema.Struct({ data: Schema.NullOr(Data), state: PanelState });
const Model = Schema.Struct({
  checking: Schema.Boolean,
  draft: Schema.String,
  reading: Reading,
});
const Message = UiSchema.TaggedEnum({
  CheckFreshness: {},
  Edited: { draft: Schema.String },
  Loaded: { reading: Reading },
  Submitted: {},
});

const statusRequest = sendPrivate(
  HttpClientRequest.get("/api/personal/knowledge/status")
);
class KnowledgeRequest extends Command.Service<KnowledgeRequest>()(
  "personal/KnowledgeRequest",
  { args: { query: Schema.NullOr(Schema.String) }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ query }) =>
          (query === null
            ? readPrivate(Status, statusRequest)
            : readPrivate(
                Results,
                sendPrivate(
                  HttpClientRequest.post("/api/personal/knowledge/search").pipe(
                    HttpClientRequest.bodyJsonUnsafe({ query })
                  )
                )
              )
          ).pipe(
            Effect.map((reading: typeof Reading.Type) =>
              Message.Loaded({ reading })
            ),
            Effect.provideService(HttpClient.HttpClient, client)
          )
    )
  );
}

const loading = { data: null, state: "loading" } as const;
const blocked = ({ data, state }: typeof Reading.Type) =>
  state === "denied" ||
  state === "disabled" ||
  (data !== null && "optedOut" in data && data.optedOut);

const afterCheck = (
  previous: typeof Data.Type | null,
  reading: typeof Reading.Type
): typeof Reading.Type => {
  const { data, state } = reading;
  if (state === "error") {
    return {
      data: {
        lagMs: null,
        lastVerifiedSyncAt: null,
        optedOut: false,
        status: "unavailable",
      },
      state: "ready",
    };
  }
  if (
    data !== null &&
    !blocked(reading) &&
    (data.status === "fresh" || data.status === "stale") &&
    previous !== null &&
    "hits" in previous
  ) {
    return {
      data: {
        hits: previous.hits,
        lagMs: data.lagMs,
        lastVerifiedSyncAt: data.lastVerifiedSyncAt,
        status: data.status,
      },
      state,
    };
  }
  return reading;
};

const freshnessChecks = Subscription.make(
  "personal/knowledge-freshness",
  Stream.tick("30 seconds").pipe(
    Stream.drop(1),
    Stream.as(Message.CheckFreshness())
  )
);
const tones = {
  empty: "neutral",
  fresh: "ok",
  stale: "warn",
  unavailable: "unknown",
} as const;

const knowledgeHits = (
  h: Html.H<typeof Message.Type>,
  data: typeof Data.Type
) => {
  if (data.status === "empty") {
    return EmptyState(h, { icon: "search", reason: "No notes are indexed" });
  }
  if (!("hits" in data) || data.status === "unavailable") {
    return null;
  }
  if (data.hits.length === 0) {
    return EmptyState(h, { icon: "search", reason: "No matching notes" });
  }
  return h.ul.class("personal-items").children(
    data.hits.map(({ citation, text }) => {
      const {
        chunkId,
        endLine,
        recordId,
        revision,
        sourceId,
        startLine,
        versionId,
      } = citation;
      return h.li
        .key(chunkId)
        .class("personal-item")
        .children(
          h.p.children(text),
          h.p
            .class("personal-meta")
            .children(
              `Source ${sourceId} · record ${recordId} · version ${versionId} · revision ${revision} · lines ${startLine}–${endLine}`
            )
        );
    })
  );
};

const knowledgeEvidence = (
  h: Html.H<typeof Message.Type>,
  data: typeof Data.Type
) => {
  const { lagMs, lastVerifiedSyncAt, status } = data;
  return h.div.class("personal-list").children(
    h.div
      .class("personal-meta")
      .children(
        StatusBadge(h, tones[status], status),
        h.span.children(
          `Last verified sync: ${lastVerifiedSyncAt ?? "Not verified"}`
        ),
        h.span.children(`Lag: ${lagMs === null ? "Unknown" : `${lagMs} ms`}`)
      ),
    status === "stale"
      ? InlineAlert(h, {
          kind: "warn",
          reason: "The last indexed snapshot may be out of date.",
        })
      : null,
    status === "unavailable"
      ? InlineAlert(h, {
          kind: "warn",
          reason: "No verified personal index is available.",
        })
      : null,
    knowledgeHits(h, data)
  );
};

export const PersonalKnowledgePanel = Html.component({
  message: Message,
  model: Model,
  name: "PersonalKnowledgePanel",
})
  .make({
    init: ($) =>
      $.set({ checking: false, draft: "", reading: loading }).run(
        KnowledgeRequest.make({ query: null })
      ),
    subscriptions: ({ model }) => [!blocked(model.reading) && freshnessChecks],
    update: {
      CheckFreshness: ($) =>
        $.model.checking ||
        $.model.reading.state === "loading" ||
        blocked($.model.reading)
          ? $.model
          : $.evolve({ checking: true }).run(
              KnowledgeRequest.make({ query: null })
            ),
      Edited: ($, { draft }) => $.evolve({ draft }),
      Loaded: ($, { reading }) =>
        $.evolve({
          checking: false,
          draft: blocked(reading) ? "" : $.model.draft,
          reading: $.model.checking
            ? afterCheck($.model.reading.data, reading)
            : reading,
        }),
      Submitted: ($) => {
        const { draft, reading } = $.model;
        return draft.trim() === "" ||
          $.model.checking ||
          reading.state === "loading" ||
          blocked(reading)
          ? $.model
          : $.evolve({ reading: loading }).run(
              KnowledgeRequest.make({ query: draft })
            );
      },
    },
    view: (h, { checking, draft, reading }) => {
      const { data, state } = reading;
      const hidden = blocked(reading);
      return Panel(h, {
        children: h.div.class("personal-list").children(
          data === null || hidden
            ? panelNotice(
                h,
                hidden && state === "ready" ? "disabled" : state,
                "Personal knowledge"
              )
            : knowledgeEvidence(h, data),
          hidden
            ? null
            : h.form
                .class("personal-form")
                .attr("autocomplete", "off")
                .on("submit", () => Message.Submitted(), {
                  preventDefault: true,
                })
                .children(
                  TextField(h, {
                    id: h.id("query"),
                    label: "Search personal notes",
                    onUpdate: (value) => Message.Edited({ draft: value }),
                    value: draft,
                  }),
                  h.div.children(
                    Button(h, {
                      disabled:
                        checking || state === "loading" || draft.trim() === "",
                      label: "Search notes",
                      type: "submit",
                    })
                  )
                )
        ),
        title: "Personal knowledge",
      });
    },
  })
  .pipe(
    Component.provide(
      KnowledgeRequest.layer.pipe(Layer.provide(FetchHttpClient.layer))
    )
  );
