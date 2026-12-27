import type { AskModelsResult } from "@homelab/api/ask";
import { describe, expect, it } from "vitest";

import {
  availabilityMessage,
  macStatus,
  modelInventory,
} from "../web/src/ask/ask-availability.ts";
import type { Reading } from "../web/src/data/reading.ts";

const model = {
  id: "qwen3:8b",
  label: "Qwen · Homelab",
  source: "homelab",
} as const;
const reading = (
  status?: AskModelsResult["homelabStatus"]
): Reading<AskModelsResult> => ({
  asOf: null,
  state: "live",
  data: {
    homelabStatus: status,
    macConfigured: false,
    macOnline: false,
    models: [model],
  },
});

describe("Chat inference status", () => {
  it.each(["unreachable", "rejected", "error", "invalid"] as const)(
    "%s is presented as unavailable and keeps the model",
    (status) => {
      const state = reading(status);
      expect(availabilityMessage(state)).toMatch(/inference unavailable/u);
      expect(modelInventory(state, null).selected).toEqual(model);
    }
  );
  it("labels older responses with no status as unknown", () => {
    expect(availabilityMessage(reading())).toMatch(/status unknown/u);
  });
  it.each(["healthy", "listed", "unconfigured"] as const)(
    "does not warn for %s",
    (status) => {
      expect(availabilityMessage(reading(status))).toBeNull();
      const state = reading(status);
      expect(
        macStatus({
          ...state,
          data: {
            macConfigured: true,
            macOnline: true,
            macStatus: status,
            models: [model],
          },
        })
      ).toBeNull();
    }
  );
  it("keeps inference status unknown for a legacy unsupported discovery check", () => {
    expect(availabilityMessage(reading("unsupported"))).toMatch(
      /status unknown/u
    );
  });
  it("does not display a stale result as current after Console RPC fails", () => {
    const state: Reading<AskModelsResult> = {
      ...reading("healthy"),
      state: "down",
    };
    expect(availabilityMessage(state)).toMatch(/status unknown/u);
  });
  it.each([
    ["rejected", "Mac inference check rejected"],
    ["unreachable", "Mac inference unavailable"],
    ["error", "Mac inference unavailable"],
    ["invalid", "Mac inference unavailable"],
  ] as const)("reports Mac inference status %s", (status, message) => {
    const state: Reading<AskModelsResult> = {
      ...reading("healthy"),
      data: {
        homelabStatus: "healthy",
        macConfigured: true,
        macOnline: true,
        macStatus: status,
        models: [model],
      },
    };
    expect(macStatus(state)).toBe(message);
  });
});
