import { it } from "@effect/vitest";
import { AskModelOption, AskModelsResult } from "@homelab/api/ask";
import { Effect, Schema } from "effect";
import { describe, expect } from "vitest";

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
  fields: Partial<AskModelsResult> = {}
): Reading<AskModelsResult> => ({
  asOf: null,
  state: "live",
  data: {
    macConfigured: false,
    macOnline: false,
    models: [model],
    ...fields,
  },
});

describe("Chat inference status", () => {
  it.effect(
    "decodes the model inventory on both sides of a rolling upgrade",
    () =>
      Effect.gen(function* () {
        const discoveryStatus = Schema.optional(
          Schema.Literals([
            "listed",
            "unreachable",
            "rejected",
            "unsupported",
            "invalid",
            "error",
            "unconfigured",
          ])
        );
        const decodeLegacy = Schema.decodeUnknownEffect(
          Schema.Struct({
            homelabStatus: discoveryStatus,
            macConfigured: Schema.Boolean,
            macOnline: Schema.Boolean,
            macStatus: discoveryStatus,
            models: Schema.Array(AskModelOption),
          })
        );
        const legacy = reading({
          homelabStatus: "unsupported",
          macStatus: "unconfigured",
        }).data;
        expect(
          yield* decodeLegacy({
            ...legacy,
            homelabHealth: "healthy",
            macHealth: "unconfigured",
          })
        ).toEqual(legacy);
        expect(
          yield* Schema.decodeUnknownEffect(AskModelsResult)(legacy)
        ).toEqual(legacy);
      })
  );
  it.each(["unreachable", "rejected", "error", "invalid"] as const)(
    "%s is presented as unavailable and keeps the model",
    (status) => {
      const state = reading({ homelabHealth: status, homelabStatus: "listed" });
      expect(availabilityMessage(state)).toMatch(/inference unavailable/u);
      expect(modelInventory(state, null).selected).toEqual(model);
    }
  );
  it("labels older responses with no status as unknown", () => {
    expect(availabilityMessage(reading())).toMatch(/status unknown/u);
  });
  it.each(["healthy", "unconfigured"] as const)(
    "does not warn for %s inference despite a failed discovery",
    (health) => {
      const state = reading({
        homelabHealth: health,
        homelabStatus: "unreachable",
        macConfigured: true,
        macHealth: health,
        macStatus: "unreachable",
      });
      expect(availabilityMessage(state)).toBeNull();
      expect(macStatus(state)).toBeNull();
    }
  );
  it.each(["listed", "unconfigured"] as const)(
    "does not warn for legacy %s discovery",
    (status) => {
      const state = reading({
        homelabStatus: status,
        macConfigured: true,
        macStatus: status,
      });
      expect(availabilityMessage(state)).toBeNull();
      expect(macStatus(state)).toBeNull();
    }
  );
  it.each([
    "unreachable",
    "rejected",
    "unsupported",
    "invalid",
    "error",
  ] as const)(
    "does not confuse a legacy %s discovery result with an inference outage",
    (status) => {
      const state = reading({
        homelabStatus: status,
        macConfigured: true,
        macStatus: status,
      });
      expect(availabilityMessage(state)).toMatch(/status unknown/u);
      expect(availabilityMessage(state, "mac")).toMatch(/status unknown/u);
      expect(macStatus(state)).toBe("Mac status unknown");
    }
  );
  it("does not display a stale result as current after Console RPC fails", () => {
    const state: Reading<AskModelsResult> = {
      ...reading({ homelabHealth: "healthy" }),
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
    const state = reading({
      macConfigured: true,
      macHealth: status,
      macOnline: true,
      macStatus: "listed",
    });
    expect(macStatus(state)).toBe(message);
  });
});
