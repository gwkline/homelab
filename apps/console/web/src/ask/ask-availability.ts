import type { AskModelSource, AskModelsResult } from "@homelab/api/ask";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import type { messages } from "./ask-composer.ts";
import { modelKey } from "./ask-composer.ts";

export const modelInventory = (
  inventory: Reading<AskModelsResult>,
  selection: string | null
) => {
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
  switch (data.macHealth) {
    case "healthy":
    case "unconfigured": {
      return null;
    }
    case "rejected": {
      return "Mac inference check rejected";
    }
    case "unreachable":
    case "error":
    case "invalid": {
      return "Mac inference unavailable";
    }
    default: {
      return data.macStatus === "listed" || data.macStatus === "unconfigured"
        ? null
        : "Mac status unknown";
    }
  }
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

export const availabilityMessage = (
  { data, state }: Reading<AskModelsResult>,
  source: "homelab" | "mac" = "homelab"
) => {
  if (state === "down") {
    return "Chat status unknown — Console couldn’t check the model service.";
  }
  const label = source === "mac" ? "Mac" : "Homelab";
  const health = source === "mac" ? data?.macHealth : data?.homelabHealth;
  switch (health) {
    case "unreachable": {
      return `${label} inference unavailable — Console couldn’t reach the chat endpoint.`;
    }
    case "rejected": {
      return `${label} inference unavailable — the model service rejected the chat check. Check the backend’s credentials.`;
    }
    case "error": {
      return `${label} inference unavailable — the model service returned an error to the chat check.`;
    }
    case "invalid": {
      return `${label} inference unavailable — Console couldn’t verify it because the model service returned an invalid response.`;
    }
    case "healthy":
    case "unconfigured": {
      return null;
    }
    case undefined: {
      const status = source === "mac" ? data?.macStatus : data?.homelabStatus;
      if (data === null || status === "listed" || status === "unconfigured") {
        return null;
      }
      if (status === "unsupported") {
        return `${label} chat status unknown — this backend doesn’t support model discovery.`;
      }
      return `${label} chat status unknown — no inference check result is available.`;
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
