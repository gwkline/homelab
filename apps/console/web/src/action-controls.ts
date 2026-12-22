import { requiresName } from "@homelab/api/action-policy";
import { ConsoleAction, maxStorageGi } from "@homelab/api/actions";
import { Button } from "@homelab/design/Button";
import { ConfirmDialog } from "@homelab/design/Dialog";
import { TextField } from "@homelab/design/TextField";
import { ToastStack } from "@homelab/design/Toast";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { actionLabels } from "./action-choices.ts";
import { ActionQueries, CanExecuteActions } from "./can-execute-actions.ts";
import { readQuery } from "./data/reading.ts";
import { ActionCommands, ExecuteAction } from "./execute-action.ts";

const disabled = "Action access is unavailable.";
const messages = UiSchema.TaggedEnum({
  AmountTyped: { value: Schema.String },
  Cancel: {},
  Confirm: {},
  Dismiss: {},
  Finished: { accepted: Schema.Boolean, text: Schema.String },
  NameTyped: { value: Schema.String },
  Open: { action: ConsoleAction },
});
const events = UiSchema.TaggedEnum({ Closed: {} });

export const ActionControlsView = Html.component({
  events,
  message: messages,
  model: Schema.Struct({
    action: Schema.NullOr(ConsoleAction),
    amount: Schema.String,
    busy: Schema.Boolean,
    name: Schema.String,
    toast: Schema.NullOr(
      Schema.Struct({ accepted: Schema.Boolean, text: Schema.String })
    ),
  }),
  name: "ActionControls",
  props: Schema.Struct({
    actions: Schema.Array(ConsoleAction),
    initial: Schema.NullOr(ConsoleAction),
  }),
  queries: { enabled: { args: () => ({}), query: CanExecuteActions } },
}).make({
  init: ({ props }) => ({
    action: props.initial,
    amount: amountOf(props.initial),
    busy: false,
    name: "",
    toast: null,
  }),
  update: {
    AmountTyped: ($, { value }) => $.evolve({ amount: value, name: "" }),
    Cancel: ($) =>
      $.props.initial ? $.emit(events.Closed()) : $.evolve({ action: null }),
    Confirm: ($) => {
      const { action, amount, busy, name } = $.model;
      const next = action && withAmount(action, amount);
      if (!next || busy || (requiresName(next) && name !== next.target.name)) {
        return $.model;
      }
      const confirmation = requiresName(next) ? next.target.name : true;
      return $.evolve({ action: null, busy: true }).run(
        ExecuteAction.make({ action: { ...next, confirmation } }).pipe(
          Command.match({
            onFailure: (error) =>
              messages.Finished({
                accepted: false,
                text:
                  error._tag === "ActionError"
                    ? failureText[error.code]
                    : "No response. Check Activity and the object before trying again.",
              }),
            onSuccess: () =>
              messages.Finished({
                accepted: true,
                text: successText(next),
              }),
          })
        )
      );
    },
    Dismiss: ($) =>
      $.props.initial ? $.emit(events.Closed()) : $.evolve({ toast: null }),
    Finished: ($, { accepted, text }) =>
      $.evolve({ busy: false, toast: { accepted, text } }),
    NameTyped: ($, { value }) => $.evolve({ name: value }),
    Open: ($, { action }) =>
      $.evolve({
        action,
        amount: amountOf(action),
        name: "",
      }),
  },
  view: (h, model) => {
    const permission = readQuery(h.queries.enabled);
    const allowed = permission.state === "live" && permission.data === true;
    const { action } = model;
    const next = action && withAmount(action, model.amount);
    const amount = amountField(action);
    return h.div.children(
      allowed
        ? h.div.class("dialog-actions").children(
            h.props.actions.map((item) =>
              Button(h, {
                disabled: model.busy,
                label: actionLabels[item._tag],
                onClick: messages.Open({ action: item }),
              })
            )
          )
        : null,
      action && allowed
        ? ConfirmDialog(h, {
            children: amount
              ? TextField(h, {
                  error: next === null ? amount.error : undefined,
                  id: amount.id,
                  label: amount.label,
                  onUpdate: (value) => messages.AmountTyped({ value }),
                  value: model.amount,
                })
              : undefined,
            confirmDisabled: next === null,
            confirmLabel: actionLabels[action._tag],
            description: `${action.target.namespace}/${action.target.name}. ${explanation(action)}`,
            destructive: next !== null && requiresName(next),
            fieldId: "action-confirm-name",
            name: action.target.name,
            onClose: () => messages.Cancel(),
            onConfirm: next ? messages.Confirm() : undefined,
            onTyped: (value) => messages.NameTyped({ value }),
            open: true,
            title: actionLabels[action._tag],
            typed: model.name,
          })
        : null,
      ToastStack(h, {
        onDismiss: () => messages.Dismiss(),
        toasts: model.toast
          ? [
              {
                id: "action-result",
                kind: model.toast.accepted ? "ok" : "danger",
                message: model.toast.text,
              },
            ]
          : unavailableToasts(
              h.props.initial !== null &&
                permission.state !== "connecting" &&
                !allowed,
              disabled
            ),
      })
    );
  },
});

const unavailableToasts = (unavailable: boolean, message: string) =>
  unavailable
    ? [{ id: "action-unavailable", kind: "danger" as const, message }]
    : [];

const amountOf = (action: ConsoleAction | null) => {
  if (action?._tag === "Scale") {
    return String(action.replicas);
  }
  return action?._tag === "ExpandPvc" ? String(action.storageGi) : "";
};

const amountField = (action: ConsoleAction | null) => {
  if (action?._tag === "Scale") {
    return {
      error: "Enter a whole number between 0 and 2,147,483,647.",
      id: "action-replicas",
      label: "Replicas",
    };
  }
  return action?._tag === "ExpandPvc"
    ? {
        error: `Enter a whole number between ${action.storageGi} and ${maxStorageGi}.`,
        id: "action-storage-gib",
        label: "Requested size (GiB)",
      }
    : null;
};

const withAmount = (
  action: ConsoleAction,
  input: string
): ConsoleAction | null => {
  if (action._tag !== "Scale" && action._tag !== "ExpandPvc") {
    return action;
  }
  const value = Number(input);
  if (!/^\d+$/u.test(input) || !Number.isSafeInteger(value)) {
    return null;
  }
  if (action._tag === "Scale") {
    return value <= 2_147_483_647 ? { ...action, replicas: value } : null;
  }
  return value >= action.storageGi && value <= maxStorageGi
    ? { ...action, storageGi: value }
    : null;
};
const successText = (action: ConsoleAction) => {
  if (action._tag === "RollbackApp") {
    return "Rollback requested. The deployer will process it.";
  }
  if (action._tag === "ResyncExternalSecret") {
    return "Resync requested. Check the last successful sync for the result.";
  }
  return "Action accepted by Kubernetes.";
};

const explanation = (action: ConsoleAction) => {
  if (action._tag === "ResyncExternalSecret") {
    return "Ask External Secrets Operator to sync again. This requests a sync; it does not confirm that the provider updated the secret.";
  }
  if (action._tag === "CleanupPvc") {
    return "Permanently removes up to 50 completed dumps older than 14 days, keeping at least the newest 14.";
  }
  if (action._tag === "ExpandPvc") {
    return "Increase the storage request. Kubernetes cannot shrink the volume again.";
  }
  if (action._tag === "TriggerBackup") {
    return "Start a separate backup of the knowledge database. Acceptance does not mean the backup succeeded.";
  }
  if (action._tag === "RunRestoreDrill") {
    return "Read the newest completed backup and verify its catalog and checksum calculation. No database is restored.";
  }
  if (action._tag === "Scale") {
    return "Zero stops all instances. Deployment automation may restore the configured count.";
  }
  if (action._tag === "DeletePod") {
    return "A controller may replace it. An unmanaged pod will not be restarted.";
  }
  if (action._tag === "RollbackApp") {
    return `Request restoration of the last known-good app template at ${action.previous.revision}. You can only request a rollback when the deployer is paused and no sync is running. Resuming the deployer may replace the restored revision.`;
  }
  if (action._tag === "ResumeDeployer") {
    return "The deployer will sync from main again and may replace a rolled-back revision.";
  }
  if (action._tag === "ResumeSchedule") {
    return "Kubernetes may run missed schedules.";
  }
  if (action._tag === "RunSchedule" || action._tag === "RetryJob") {
    return "This starts a separate run; it can run alongside an existing job.";
  }
  if (action._tag === "SuspendSchedule" || action._tag === "PauseDeployer") {
    return "New scheduled runs pause. Runs in progress continue.";
  }
  return "Kubernetes will replace the instances according to the rollout strategy.";
};
const failureText = {
  "audit-unavailable": "Audit logging is unavailable. No action was started.",
  "confirmation-required": "The confirmation did not match.",
  conflict: "The object changed or disappeared. Refresh before trying again.",
  forbidden: "This operation was denied.",
  "not-eligible": "This object or operation is not eligible.",
  unavailable: "The action service is unavailable.",
  "unknown-outcome":
    "The outcome is unknown. Check Activity and the object before trying again.",
} as const;

export const ActionControls = Component.provide(ActionControlsView, [
  ActionCommands,
  ActionQueries,
]);
export const detailActions = (actions: readonly ConsoleAction[]) =>
  actions.length > 0 &&
  Component.child(ActionControls, { props: { actions, initial: null } });
