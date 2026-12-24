import { Button } from "@homelab/design/Button";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { Status } from "@homelab/design/Status";
import type {
  KnowledgeIngestJob,
  KnowledgeSource,
} from "@homelab/domain/knowledge";
import type { Html } from "effect/ui/html";

import { httpUrl } from "./source-url.ts";

export const sourceName = (source: KnowledgeSource) => {
  if (source.repo === null) {
    return source.sourceId;
  }
  return source.path === null ? source.repo : `${source.repo} · ${source.path}`;
};

const kinds = { file: "File", github: "GitHub", url: "URL", web: "Website" };
const jobStates = {
  dead: ["danger", "Failed"],
  pending: ["neutral", "Waiting to start"],
  retryable: ["warn", "Waiting to retry"],
  running: ["neutral", "Running"],
  succeeded: ["ok", "Finished"],
} as const;

export const JobStatus = <M>(
  h: Html.H<M>,
  state: KnowledgeIngestJob["status"],
  label: string = jobStates[state][1]
) => Status(h, jobStates[state][0], label);

const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const hasRepositoryUrl = (source: KnowledgeSource) =>
  (source.url?.trim() ?? "") !== "";

const sourceLink = <M>(h: Html.H<M>, row: KnowledgeSource) => {
  const url = httpUrl(row.url);
  if (url === null) {
    return null;
  }
  if (
    row.kind === "github" &&
    url.hostname === "github.com" &&
    /^\/[^/]+\/[^/]+\/?$/u.test(url.pathname) &&
    row.ref &&
    row.path
  ) {
    const path = row.path.split("/").map(encodeURIComponent).join("/");
    url.pathname = `${url.pathname.replace(/\/$/u, "").replace(/\.git$/u, "")}/tree/${encodeURIComponent(row.ref)}/${path}`;
  }
  return h.a
    .attrs({ href: url.href, rel: "noreferrer", target: "_blank" })
    .children(
      h.span.children(sourceName(row)),
      row.ref ? ` @ ${row.ref}` : null
    );
};

export const SourcesTable = <M>(
  h: Html.H<M>,
  rows: readonly KnowledgeSource[],
  makeSync: (source: KnowledgeSource) => M | undefined
) => {
  const options = {
    caption: "Knowledge sources",
    cardValue: (row: KnowledgeSource, key: string) => {
      if (key === "source") {
        return sourceLink(h, row);
      }
      if (key === "job" && row.currentJob) {
        return JobStatus(h, row.currentJob.status);
      }
      if (key === "sync" && row.kind === "github" && hasRepositoryUrl(row)) {
        const message = makeSync(row);
        return Button(h, {
          disabled: message === undefined,
          label: "Sync",
          onClick: message,
          size: "sm",
          variant: "secondary",
        });
      }
    },
    columns: [
      { cell: sourceName, key: "source", label: "Source", priority: 1 },
      {
        cell: (row: KnowledgeSource) => kinds[row.kind],
        key: "kind",
        label: "Kind",
        priority: 4,
      },
      {
        align: "end",
        cell: (row: KnowledgeSource) => row.documentCount.toLocaleString(),
        key: "documents",
        label: "Documents",
        priority: 5,
      },
      {
        align: "end",
        cell: (row: KnowledgeSource) => row.chunkCount.toLocaleString(),
        key: "chunks",
        label: "Chunks",
        priority: 6,
      },
      {
        cell: (row: KnowledgeSource) =>
          row.lastSyncAt === null
            ? "Not yet"
            : time.format(new Date(row.lastSyncAt)),
        key: "lastSync",
        label: "Last sync",
        priority: 7,
      },
      {
        cell: (row: KnowledgeSource) =>
          row.currentJob
            ? jobStates[row.currentJob.status][1]
            : "No active job",
        key: "job",
        label: "Current job",
        priority: 2,
      },
      {
        cell: (row: KnowledgeSource) => row.lastError?.message ?? "—",
        key: "error",
        label: "Last error",
        priority: 8,
      },
      {
        cell: (row: KnowledgeSource) => {
          if (row.kind !== "github") {
            return "Imported separately";
          }
          return hasRepositoryUrl(row) ? "—" : "Repository URL not configured";
        },
        key: "sync",
        label: "Action",
        priority: 3,
      },
    ] as const,
    empty: "No indexed sources in this corpus.",
    rowKey: (row: KnowledgeSource) => row.sourceId,
    rows,
  };
  return h.div.children(
    h.div.class("knowledge-source-wide").children(
      DataTableNarrow(h, {
        ...options,
        mode: "table",
        tableValue: options.cardValue,
      })
    ),
    h.div
      .class("knowledge-source-narrow")
      .children(DataTableNarrow(h, { ...options, mode: "cards" }))
  );
};
