import { Button } from "@homelab/design/Button";
import { StatusBadge } from "@homelab/design/Status";
import type { PersonalTask } from "@homelab/personal-tasks/types";
import { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import { field, RecordForm, words } from "./records-view.ts";
import { consoleClaimant, taskMutations } from "./tasks-client.ts";
import { Message } from "./tasks-model.ts";
import type { Model } from "./tasks-model.ts";

type H = Html.H<Message>;
const request = (
  mutation: Parameters<typeof Message.MutationRequested>[0]["mutation"]
) => Message.MutationRequested({ mutation });
const editAction = (key: string, value: string) =>
  Message.ActionEdited({ field: key, value });
const stateTone = {
  blocked: "warn",
  pending: "neutral",
  running: "info",
  verified: "ok",
} as const;
export const taskStatus = (h: H, state: PersonalTask["state"]) =>
  StatusBadge(h, stateTone[state], words(state));

const verify = (
  task: PersonalTask,
  claimToken: string,
  fields: Model["action"]
) => {
  const digest = field(fields, "digest");
  const kind = field(fields, "kind");
  const uri = field(fields, "uri");
  if (digest && kind && uri) {
    return request(
      taskMutations.verify(task, claimToken, {
        digest,
        id: crypto.randomUUID(),
        kind,
        recordedAt: DateTime.formatIso(DateTime.nowUnsafe()),
        uri,
      })
    );
  }
  return digest || kind || uri || task.evidenceRefs.length === 0
    ? Message.Invalid()
    : request(taskMutations.verify(task, claimToken));
};

const Commitments = (h: H, task: PersonalTask, canConfirm: boolean) =>
  h.div.class("personal-list").children(
    h.h3.children("Commitments"),
    task.proposedCommitments.length === 0
      ? h.p.children("No commitments proposed.")
      : h.ul.class("personal-items").children(
          task.proposedCommitments.map((proposal) =>
            h.li
              .key(proposal.id)
              .class("personal-item")
              .children(
                h.strong.children(proposal.summary),
                h.p.children(
                  proposal.confirmedByOwner
                    ? `Confirmed by owner · ${proposal.confirmedAt ?? "Time not recorded"}`
                    : "Proposal · not confirmed"
                ),
                proposal.confirmedByOwner || !canConfirm
                  ? null
                  : h.div.children(
                      Button(h, {
                        label: "Confirm commitment",
                        onClick: request(
                          taskMutations.confirm(task, proposal.id)
                        ),
                        size: "sm",
                      })
                    )
              )
          )
        )
  );

const Verification = (
  h: H,
  task: PersonalTask,
  claimToken: string,
  fields: Model["action"],
  canWrite: boolean
) => {
  if (task.proposedCommitments.some((entry) => !entry.confirmedByOwner)) {
    return h.p.children(
      "Confirm each proposed commitment before verifying this task."
    );
  }
  return h.div.class("personal-list").children(
    RecordForm(h, {
      busy: !canWrite,
      fields: [
        ["uri", "Evidence reference"],
        ["kind", "Evidence kind"],
        ["digest", "Evidence digest"],
      ],
      label: "Verify task",
      onEdit: editAction,
      onSubmit: () => verify(task, claimToken, fields),
      values: fields,
    }),
    task.evidenceRefs.length === 0
      ? null
      : h.p
          .class("personal-meta")
          .children(
            "Leave all evidence fields blank to verify using existing evidence."
          )
  );
};

export const TaskDetail = (
  h: H,
  task: PersonalTask,
  model: Model,
  canWrite: boolean
) => {
  const claim = task.activeClaim;
  const manualClaim =
    claim?.claimantId === consoleClaimant && claim.stepId === null
      ? claim
      : null;
  return h.div.class("personal-desk").children(
    h.div
      .class("personal-meta")
      .children(taskStatus(h, task.state), `Revision ${task.revision}`),
    h.div
      .class("personal-scope")
      .children(
        h.p.children(`Deadline: ${task.deadline ?? "None set"}`),
        h.p.children(
          `Claim: ${claim === null ? "None" : `${claim.claimantId} · expires ${claim.leaseExpiresAt}`}`
        ),
        task.blockedReason === null
          ? null
          : h.p.children(`Blocked: ${task.blockedReason}`)
      ),
    h.div.class("personal-list").children(
      h.h3.children("Evidence"),
      task.evidenceRefs.length === 0
        ? h.p.children("No evidence recorded.")
        : h.ul.class("personal-items").children(
            task.evidenceRefs.map((entry) =>
              h.li
                .key(entry.id)
                .class("personal-item")
                .children(
                  h.strong.children(entry.kind),
                  h.p.children(entry.uri),
                  h.p
                    .class("personal-meta")
                    .children(`Digest: ${entry.digest} · ${entry.recordedAt}`)
                )
            )
          )
    ),
    Commitments(h, task, canWrite && (claim === null || claim.stepId === null)),
    task.state === "pending"
      ? h.div.children(
          Button(h, {
            disabled: !canWrite,
            label: "Claim for 30 minutes",
            onClick: request(taskMutations.claim(task)),
          })
        )
      : null,
    task.state === "pending" || manualClaim !== null
      ? RecordForm(h, {
          busy: !canWrite,
          fields: [["reason", "Block reason"]],
          label: "Block task",
          onEdit: editAction,
          onSubmit: () => {
            const reason = field(model.action, "reason");
            return reason
              ? request(taskMutations.block(task, reason))
              : Message.Invalid();
          },
          values: model.action,
        })
      : null,
    manualClaim === null
      ? null
      : Verification(h, task, manualClaim.claimToken, model.action, canWrite)
  );
};
