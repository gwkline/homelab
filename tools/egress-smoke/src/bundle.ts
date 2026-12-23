import { fileURLToPath } from "node:url";

import { Data, Effect } from "effect";
import { build } from "esbuild";

const configMapLimit = 1024 * 1024;

class BundleFailure extends Data.TaggedError("BundleFailure")<{
  readonly message: string;
}> {}

export const bundleProbe = Effect.tryPromise({
  catch: (cause) => new BundleFailure({ message: String(cause) }),
  try: () =>
    build({
      bundle: true,
      entryPoints: [fileURLToPath(new URL("main.ts", import.meta.url))],
      format: "esm",
      minify: true,
      platform: "node",
      target: "node22",
      write: false,
    }),
}).pipe(
  Effect.flatMap(({ outputFiles: [probe] }) =>
    probe !== undefined && probe.contents.length <= configMapLimit
      ? Effect.succeed(probe.text)
      : Effect.fail(
          new BundleFailure({
            message:
              "Probe bundle is missing or exceeds the ConfigMap size limit",
          })
        )
  )
);
