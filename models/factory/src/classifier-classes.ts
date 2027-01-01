// @effect-diagnostics asyncFunction:off -- loads the class config from disk
import nodePath from "node:path";

import { readUtf8 } from "./io.ts";

export interface ClassConfig {
  readonly labels: readonly string[];
  readonly needsGavin: readonly string[];
  readonly autoClear: readonly string[];
  readonly legacyMap: Readonly<Record<string, string>>;
  readonly keys: Readonly<Record<string, string>>;
  readonly unsubscribeHeuristic: {
    readonly minMessages: number;
  };
}

export const DEFAULT_CLASS_CONFIG_PATH = nodePath.join(
  import.meta.dirname,
  "../classifier-classes.json"
);

const asRecord = (value: unknown, context: string): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${context}: expected an object`);
  }
  return value as Record<string, unknown>;
};

export const parseClassConfig = (
  value: unknown,
  context: string
): ClassConfig => {
  const record = asRecord(value, context);
  if (!Array.isArray(record.labels) || record.labels.length === 0) {
    throw new Error(`${context}: labels must be a non-empty array`);
  }
  const heuristic = asRecord(
    record.unsubscribeHeuristic ?? { minMessages: 5 },
    `${context}.unsubscribeHeuristic`
  );
  return {
    autoClear: Array.isArray(record.autoClear)
      ? record.autoClear.map(String)
      : ["archive", "unsubscribe", "not-needed"],
    keys:
      record.keys !== undefined &&
      record.keys !== null &&
      typeof record.keys === "object" &&
      !Array.isArray(record.keys)
        ? Object.fromEntries(
            Object.entries(record.keys as Record<string, unknown>).map(
              ([key, label]) => [key, String(label)]
            )
          )
        : { a: "archive", r: "reply", u: "unsubscribe", w: "wait_for_gavin" },
    labels: record.labels.map(String),
    legacyMap:
      record.legacyMap !== undefined &&
      record.legacyMap !== null &&
      typeof record.legacyMap === "object" &&
      !Array.isArray(record.legacyMap)
        ? Object.fromEntries(
            Object.entries(record.legacyMap as Record<string, unknown>).map(
              ([from, to]) => [from, String(to)]
            )
          )
        : {},
    needsGavin: Array.isArray(record.needsGavin)
      ? record.needsGavin.map(String)
      : ["reply", "wait_for_gavin"],
    unsubscribeHeuristic: {
      minMessages:
        typeof heuristic.minMessages === "number" ? heuristic.minMessages : 5,
    },
  };
};

export const loadClassConfig = async (
  path = DEFAULT_CLASS_CONFIG_PATH
): Promise<ClassConfig> =>
  parseClassConfig(JSON.parse(await readUtf8(path)) as unknown, path);

export const mapLabel = (
  value: string,
  config: ClassConfig,
  context: string,
  legacy = false
): string => {
  if (!legacy && (config.labels.includes(value) || value === "not-needed")) {
    return value;
  }
  const mapped = config.legacyMap[value];
  if (mapped !== undefined) {
    return mapped;
  }
  if (config.labels.includes(value) || value === "not-needed") {
    return value;
  }
  throw new Error(`${context}: unknown label ${value}`);
};

export const looksLegacy = (labels: readonly string[]): boolean =>
  labels.some((label) => label === "respond" || label === "mark-read");

export const isNeedsGavin = (label: string, config: ClassConfig): boolean =>
  config.needsGavin.includes(label);

export const isAutoClear = (label: string, config: ClassConfig): boolean =>
  config.autoClear.includes(label);
