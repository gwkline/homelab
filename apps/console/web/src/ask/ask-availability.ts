import type { AskModelSource, AskModelsResult } from "@homelab/api/ask";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import type { messages } from "./ask-composer.ts";
import { modelKey } from "./ask-composer.ts";

export const modelInventory = (
  inventory: Reading<AskModelsResult>,
  selection: string | null
) => {
  // Discovery is not an inference health check. Keep every configured
  // backend selectable even if its model-list endpoint does not respond.
  const models = inventory.data?.models ?? [];
  const selected =
    models.find((option) => modelKey(option) === selection) ?? models[0];
  return { models, selected };
};

export const macStatus = ({ data, state }: Reading<AskModelsResult>) => {
  if (!data?.macConfigured) {
    return null;
  }
  if (state === "down") {
    return "Mac status unknown";
  }
  return data.macOnline
    ? "Mac model list reachable"
    : "Mac model list unavailable";
};

export const selectedStatus = (
  source: AskModelSource | undefined,
  label: string | undefined,
  inventory: Reading<AskModelsResult>
) => {
  if (source === "voice") {
    return label ?? null;
  }
  return source === "mac" ? macStatus(inventory) : null;
};

// Discovery checks /models, not /chat/completions. Keep the configured
// model selectable: a failed or unsupported discovery call alone cannot
// establish that inference is down.
export const availabilityMessage = (
  { data, state }: Reading<AskModelsResult>,
  source: "homelab" | "mac" = "homelab"
) => {
  if (state === "down") {
    return "Chat status unknown — Console couldn’t check the model service.";
  }
  const label = source === "mac" ? "Mac" : "Homelab";
  const status = source === "mac" ? data?.macStatus : data?.homelabStatus;
  switch (status) {
    case "unreachable": {
      return `${label} chat availability unknown — Console couldn’t reach the model-list endpoint. Inference may still work; try sending a message or retry.`;
    }
    case "rejected": {
      return `${label} chat status unknown — the model check was rejected. Check the backend’s credentials.`;
    }
    case "error": {
      return `${label} chat status unknown — the model service returned an error to the model check.`;
    }
    case "invalid": {
      return `${label} chat status unknown — the model service returned an invalid model list.`;
    }
    case "unsupported": {
      return `${label} chat status unknown — this backend doesn’t support the model-list check. Chat may still work.`;
    }
    case "listed":
    case "unconfigured": {
      return null;
    }
    default: {
      return data === null
        ? null
        : `${label} chat status unknown — model discovery status is unavailable.`;
    }
  }
};

export const AskAvailability = (
  h: Html.H<typeof messages.Type>,
  inventory: Reading<AskModelsResult>,
  source: "homelab" | "mac" | "voice" = "homelab"
) => {
  if (source === "voice") {
    return null;
  }
  const message = availabilityMessage(inventory, source);
  return message === null
    ? null
    : h.div
        .class("ask-availability")
        .attr("role", "status")
        .attr("aria-live", "polite")
        .children(message);
};
