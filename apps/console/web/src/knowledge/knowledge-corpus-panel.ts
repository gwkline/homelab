import { KnowledgeJobResult } from "@homelab/api/knowledge";
import type { KnowledgeSourcesResult } from "@homelab/api/knowledge";
import { ConfirmDialog } from "@homelab/design/Dialog";
import { KnowledgeIngestJob, KnowledgeSource } from "@homelab/domain/knowledge";
import { Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import { GetKnowledgeJob, isActiveJob } from "./get-knowledge-job.ts";
import { KnowledgeClientLive } from "./knowledge-client.ts";
import {
  JobStatus,
  sourceName,
  SourcesTable,
} from "./knowledge-sources-table.ts";
import { ListKnowledgeSources } from "./list-knowledge-sources.ts";
import { SyncKnowledgeSource } from "./sync-knowledge-source.ts";

const messages = UiSchema.TaggedEnum({
  Cancel: {},
  Confirm: {},
  Finished: { result: KnowledgeJobResult },
  Open: { source: KnowledgeSource },
});

const failedStatus = {
  denied: "Corpus access was denied.",
  notFound: "This source or job is no longer available.",
  unavailable: "Corpus management is unavailable.",
  unconfigured: "Corpus management is not configured.",
  unknownOutcome:
    "Could not confirm the sync request. Check the source or Activity before trying again.",
};

const inventoryStatus = ({
  data,
  state,
}: Reading<typeof KnowledgeSourcesResult.Type>) => {
  if (data === null) {
    return state === "down"
      ? failedStatus.unavailable
      : "Loading indexed sources…";
  }
  if (data._tag !== "available") {
    return failedStatus[data._tag];
  }
  if (state === "down") {
    return "Source updates paused. Showing the last known inventory.";
  }
  return data.canSync ? null : "Only authorized operators can start a sync.";
};

const JobProgress = Html.component({
  message: Schema.Never,
  model: Schema.Struct({}),
  name: "KnowledgeJobProgress",
  props: Schema.Struct({ initial: KnowledgeIngestJob }),
  queries: {
    job: {
      args: ({ props }) => ({ jobId: props.initial.jobId }),
      query: GetKnowledgeJob,
    },
  },
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const { initial } = h.props;
    const reading = readQuery(h.queries.job);
    const result = reading.data;
    const job = result?._tag === "available" ? result.job : initial;
    const label =
      job.status === "succeeded"
        ? "Source scan finished. Any new indexing jobs run separately."
        : undefined;
    return h.div
      .attrs({ "aria-live": "polite" })
      .class("knowledge-job")
      .children(
        h.span.children(`Sync for ${job.sourceId}: `),
        result !== null && result._tag !== "available"
          ? failedStatus[result._tag]
          : JobStatus(h, job.status, label),
        reading.state === "down" ? " Updates paused." : null,
        job.error === null ? null : h.p.children(job.error)
      );
  },
});

const Panel = Html.component({
  children: ({ model }) => ({
    progress:
      model.sync?._tag === "available" &&
      Component.child(JobProgress, {
        key: model.sync.job.jobId,
        props: { initial: model.sync.job },
      }),
  }),
  message: messages,
  model: Schema.Struct({
    busy: Schema.Boolean,
    selected: Schema.NullOr(KnowledgeSource),
    sync: Schema.NullOr(KnowledgeJobResult),
  }),
  name: "KnowledgeCorpusPanel",
  props: Schema.Struct({}),
  queries: {
    sources: { args: () => ({}), query: ListKnowledgeSources },
  },
}).make({
  init: () => ({ busy: false, selected: null, sync: null }),
  update: {
    Cancel: ($) => $.evolve({ selected: null }),
    Confirm: ($) => {
      const { busy, selected } = $.model;
      if (busy || selected === null) {
        return $.model;
      }
      return $.evolve({ busy: true, selected: null, sync: null }).run(
        SyncKnowledgeSource.make({
          confirmed: true,
          sourceId: selected.sourceId,
        }).pipe(
          Command.match({
            onFailure: (error) =>
              messages.Finished({
                result: {
                  _tag:
                    error._tag === "ActionError" && error.code === "forbidden"
                      ? "denied"
                      : "unknownOutcome",
                },
              }),
            onSuccess: (result) => messages.Finished({ result }),
          })
        )
      );
    },
    Finished: ($, { result }) => $.evolve({ busy: false, sync: result }),
    Open: ($, { source }) => $.evolve({ selected: source }),
  },
  view: (h, { busy, selected, sync }) => {
    const reading = readQuery(h.queries.sources);
    const { data } = reading;
    const status = inventoryStatus(reading);
    let progress = busy ? "Requesting sync…" : null;
    if (sync !== null && sync._tag !== "available") {
      progress = failedStatus[sync._tag];
    }
    return h.section
      .attrs({ "aria-labelledby": "knowledge-sources-title" })
      .class("knowledge-corpus")
      .children(
        h.h2.id("knowledge-sources-title").children("Indexed sources"),
        status === null
          ? null
          : h.p.attrs({ "aria-live": "polite" }).children(status),
        h.children.progress(),
        progress === null
          ? null
          : h.p.attrs({ "aria-live": "polite" }).children(progress),
        data?._tag === "available"
          ? h.div
              .attrs({
                "aria-label": "Indexed source table",
                role: "region",
                tabindex: "0",
              })
              .class("knowledge-source-table")
              .children(
                SourcesTable(h, data.sources, (source) =>
                  busy ||
                  reading.state !== "live" ||
                  !data.canSync ||
                  (source.currentJob !== null &&
                    isActiveJob(source.currentJob.status))
                    ? undefined
                    : messages.Open({ source })
                )
              )
          : null,
        selected === null
          ? null
          : ConfirmDialog(h, {
              confirmLabel: "Start sync",
              description: `Queue an indexing job for ${sourceName(selected)}.`,
              fieldId: "confirm-knowledge-sync",
              name: sourceName(selected),
              onClose: () => messages.Cancel(),
              onConfirm: messages.Confirm(),
              open: true,
              title: "Sync source?",
            })
      );
  },
});

export const KnowledgeCorpusPanel = Panel.pipe(
  Component.provide(
    Layer.mergeAll(
      GetKnowledgeJob.layer,
      ListKnowledgeSources.layer,
      SyncKnowledgeSource.layer
    ).pipe(Layer.provide(KnowledgeClientLive))
  )
);
