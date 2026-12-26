import { readFile } from "node:fs/promises";

import { build } from "bun";

const [target] = process.argv.slice(2);
const result = await build({
  compile: { outfile: "/out/deploy", target },
  entrypoints: ["deploy/deployer/src/deploy.ts"],
  plugins: [
    {
      name: "defer-alchemy-container-runtime-resolution",
      setup(builder) {
        builder.onLoad(
          {
            filter:
              /[\\/]@alchemy\.run[\\/]docker[\\/](?:src|lib)[\\/]ContainerRuntime\.(?:ts|js)$/u,
          },
          async ({ path }) => {
            const source = await readFile(path, "utf-8");
            // Applying raw manifests never builds container entrypoints.
            const contents = source.replaceAll(
              /platformModule: (?<resolve>import\.meta\.resolve\("alchemy\/Runtime\/Container(?:Node|Bun)"\)),/gu,
              "get platformModule() { return $<resolve>; },"
            );
            if (contents === source) {
              throw new Error("Alchemy container runtime resolution changed");
            }
            return { contents, loader: path.endsWith(".ts") ? "ts" : "js" };
          }
        );
      },
    },
  ],
});
if (!result.success) {
  throw new AggregateError(result.logs, "Could not compile the deployer");
}
console.log(`Compiled /out/deploy (${target})`);
