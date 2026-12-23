import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { CliOutcome } from "./errors.ts";

export const isMainModule = (moduleUrl: string): boolean => {
  const [, entry] = process.argv;
  if (entry === undefined || entry.length === 0) {
    return false;
  }
  try {
    return pathToFileURL(realpathSync(entry)).href === moduleUrl;
  } catch {
    return false;
  }
};

export const repoRootFrom = (moduleUrl: string): string =>
  path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../../..");

export const writeOutcome = (outcome: CliOutcome): void => {
  for (const line of outcome.stdout) {
    process.stdout.write(`${line}\n`);
  }
  for (const line of outcome.stderr) {
    process.stderr.write(`${line}\n`);
  }
};
