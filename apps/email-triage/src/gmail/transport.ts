// The Gmail transport boundary: one Effect interface, two live layers
// (executor and oauth), selected by env GMAIL_TRANSPORT. The interface
// carries nothing transport-specific so the pipeline composes either one
// identically.
import { Context } from "effect";
import type { Effect } from "effect";

import type { GmailMessage, TriageError } from "../domain.ts";

// One readback row for verification: either the current label list or a
// per-id readback error (which is a verification failure, not a
// transport failure).
export interface LabelsReadback {
  readonly err?: string;
  readonly id: string;
  readonly labels?: readonly string[];
}

export interface GmailTransportService {
  readonly verify: (
    purpose: "dry-run" | "evaluation" | "write"
  ) => Effect.Effect<string | null, TriageError>;
  readonly canWrite: boolean;
  readonly listPage: (
    cursor: string | null,
    limit: number
  ) => Effect.Effect<MessagePage, TriageError>;
  // metadata for a batch of ids: From, Subject, snippet, labelIds.
  readonly metadata: (
    ids: readonly string[]
  ) => Effect.Effect<readonly GmailMessage[], TriageError>;
  // ONE batchModify removing exactly ["INBOX"]; UNREAD is never touched.
  readonly batchModify: (
    ids: readonly string[]
  ) => Effect.Effect<void, TriageError>;
  // read back current labels for verification (INBOX gone, UNREAD kept).
  readonly labelsFor: (
    ids: readonly string[]
  ) => Effect.Effect<readonly LabelsReadback[], TriageError>;
}

export interface MessagePage {
  readonly ids: readonly string[];
  readonly next: string | null;
}

export class GmailTransport extends Context.Service<
  GmailTransport,
  GmailTransportService
>()("homelab/email-triage/GmailTransport") {}
