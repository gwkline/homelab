// Measure the initial static-import closure and every emitted JavaScript
// file. Lazy routes stay out of the startup gzip number, but still count
// toward the all-routes raw ceiling.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { NodeRuntime } from "@effect/platform-node";
import { Effect, Schema } from "effect";

import { BUDGETS } from "./budgets.ts";
import { decodeBundleManifest } from "./decode.ts";
import type { BundleManifest } from "./decode.ts";

export type ManifestChunk = BundleManifest[string];

class BundleCheckError extends Schema.TaggedError<BundleCheckError>()(
  "BundleCheckError",
  { message: Schema.String }
) {}

export interface BundleMeasurement {
  readonly initialJavascriptFiles: readonly string[];
  readonly initialJavascriptGzipBytes: number;
  readonly allJavascriptRawBytes: number;
}

export const measureBundle = (
  manifest: BundleManifest,
  emittedFiles: ReadonlyMap<string, Uint8Array>
): Effect.Effect<BundleMeasurement, BundleCheckError> =>
  Effect.gen(function* () {
    const pending = ["index.html"];
    const visitedChunks = new Set<string>();
    const initialFiles = new Set<string>();

    while (pending.length > 0) {
      const key = pending.pop();
      if (key === undefined || visitedChunks.has(key)) {
        continue;
      }
      visitedChunks.add(key);

      const chunk = manifest[key];
      if (chunk === undefined) {
        return yield* Effect.fail(
          new BundleCheckError({ message: `No Vite manifest entry for ${key}` })
        );
      }
      initialFiles.add(chunk.file);
      pending.push(...(chunk.imports ?? []));
    }

    const manifestJavascriptFiles = new Set(
      Object.values(manifest)
        .map(({ file }) => file)
        .filter((file) => file.endsWith(".js"))
    );
    for (const file of manifestJavascriptFiles) {
      if (!emittedFiles.has(file)) {
        return yield* Effect.fail(
          new BundleCheckError({
            message: `Vite manifest references missing JavaScript file ${file}`,
          })
        );
      }
    }

    let allJavascriptRawBytes = 0;
    for (const [file, bytes] of emittedFiles) {
      if (file.endsWith(".js")) {
        allJavascriptRawBytes += bytes.byteLength;
      }
    }
    let initialJavascriptGzipBytes = 0;
    for (const file of initialFiles) {
      const bytes = emittedFiles.get(file);
      if (bytes === undefined) {
        return yield* Effect.fail(
          new BundleCheckError({
            message: `Initial JavaScript file is missing from build: ${file}`,
          })
        );
      }
      initialJavascriptGzipBytes += gzipSync(bytes).length;
    }

    return {
      allJavascriptRawBytes,
      initialJavascriptFiles: [...initialFiles].toSorted(),
      initialJavascriptGzipBytes,
    };
  });

const readJavascriptFiles = (directory: string): [string, Buffer][] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return readJavascriptFiles(filePath);
    }
    if (!entry.isFile() || !entry.name.endsWith(".js")) {
      return [];
    }
    return [
      [
        path
          .relative(path.resolve(import.meta.dirname, "../web/dist"), filePath)
          .split(path.sep)
          .join("/"),
        readFileSync(filePath),
      ],
    ];
  });

const run = Effect.gen(function* () {
  const dist = path.resolve(import.meta.dirname, "../web/dist");
  const manifestText = readFileSync(
    path.join(dist, ".vite/manifest.json"),
    "utf-8"
  );
  const manifest = yield* decodeBundleManifest(manifestText);
  const emittedFiles = new Map(readJavascriptFiles(path.join(dist, "assets")));
  const measurement = yield* measureBundle(manifest, emittedFiles);

  yield* Effect.logInfo(
    `Initial JavaScript: ${measurement.initialJavascriptGzipBytes} bytes gzip. All JavaScript: ${measurement.allJavascriptRawBytes} bytes raw.`
  );
  if (
    measurement.initialJavascriptGzipBytes >
      BUDGETS.initialJavascriptGzipBytes ||
    measurement.allJavascriptRawBytes > BUDGETS.bundleRawKib * 1024
  ) {
    return yield* Effect.fail(
      new BundleCheckError({
        message: `Keep startup JavaScript at most ${BUDGETS.initialJavascriptGzipBytes} bytes gzip and all routes at most ${BUDGETS.bundleRawKib} KiB raw.`,
      })
    );
  }
});

if (process.argv[1] === import.meta.filename) {
  NodeRuntime.runMain(run);
}
