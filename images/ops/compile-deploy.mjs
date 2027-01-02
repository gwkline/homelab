import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { build } from "bun";
import { Console, Data, Effect, FileSystem } from "effect";

class DeployCompileError extends Data.TaggedError("DeployCompileError") {}

// Applying raw manifests never builds container entrypoints.
const deferRuntimeResolution = (source) =>
  source.replaceAll(
    /platformModule: (?<resolve>import\.meta\.resolve\("alchemy\/Runtime\/Container(?:Node|Bun)"\)),/gu,
    "get platformModule() { return $<resolve>; },"
  );

const buildConfig = (target, loadRuntime) => ({
  compile: { outfile: "/out/deploy", target },
  // Sigil's terminal DevTools are not part of the deployer. Bun resolves the
  // guarded dynamic import even when the guard is disabled at build time.
  define: { "process.env.SIGIL_DEV": '"false"' },
  entrypoints: ["deploy/deployer/src/deploy.ts"],
  external: ["react-devtools-core"],
  plugins: [
    {
      name: "defer-alchemy-container-runtime-resolution",
      setup(builder) {
        builder.onLoad(
          {
            filter:
              /[\\/]@alchemy\.run[\\/]docker[\\/](?:src|lib)[\\/]ContainerRuntime\.(?:ts|js)$/u,
          },
          ({ path }) => loadRuntime(path)
        );
      },
    },
  ],
  throw: false,
});

export const compileDeploy = Effect.fnUntraced(
  function* compile(target, runBuild) {
    const fs = yield* FileSystem.FileSystem;
    const config = buildConfig(target, (path) =>
      Effect.runPromise(
        fs.readFileString(path).pipe(
          Effect.flatMap((source) => {
            const contents = deferRuntimeResolution(source);
            return contents === source
              ? Effect.fail(
                  new DeployCompileError({
                    message: "Alchemy container runtime resolution changed",
                    path,
                  })
                )
              : Effect.succeed({
                  contents,
                  loader: path.endsWith(".ts") ? "ts" : "js",
                });
          })
        )
      )
    );
    const compileError = (cause) =>
      new DeployCompileError({
        cause,
        message: "Could not compile the deployer",
        target,
      });
    const result = yield* Effect.tryPromise({
      catch: compileError,
      try: () => runBuild(config),
    });
    if (!result.success) {
      for (const log of result.logs) {
        yield* Console.error(log);
      }
      return yield* compileError(
        new AggregateError(result.logs, "Bun build reported errors")
      );
    }
    yield* Console.log(`Compiled /out/deploy (${target})`);
  }
);

if (import.meta.main) {
  const [target] = process.argv.slice(2);
  compileDeploy(target, build).pipe(
    Effect.provide(NodeFileSystem.layer),
    NodeRuntime.runMain
  );
}
