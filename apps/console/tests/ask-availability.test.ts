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

describe("Chat discovery status", () => {
  it.each([
    "unreachable",
    "rejected",
    "unsupported",
    "error",
    "invalid",
  ] as const)(
    "%s is not presented as proof inference is down and keeps the model",
    (status) => {
      const state = reading(status);
      expect(availabilityMessage(state)).toMatch(/unknown/u);
      expect(modelInventory(state, null).selected).toEqual(model);
    }
  );
  it("labels older responses with no status as unknown", () => {
    expect(availabilityMessage(reading())).toMatch(/status unknown/u);
  });
  it("does not claim inference is healthy from a successful model list", () => {
    expect(availabilityMessage(reading("listed"))).toBeNull();
  });
  it("does not display stale discovery as current after Console RPC fails", () => {
    const state: Reading<AskModelsResult> = {
      ...reading("listed"),
      state: "down",
    };
    expect(availabilityMessage(state)).toMatch(/status unknown/u);
  });
  it("labels Mac discovery rather than claiming inference is online", () => {
    const state: Reading<AskModelsResult> = {
      ...reading("listed"),
      data: {
        homelabStatus: "listed",
        macConfigured: true,
        macOnline: true,
        models: [model],
      },
    };
    expect(macStatus(state)).toBe("Mac model list reachable");
  });
});
