// The bundle-size check (SP-24): the built web app's scripts against
// the budget. Runs against web/dist, so it proves what ships, not
// what the bundler promises — a step that grows the bundle fails CI
// with the number it reached.
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { BUDGETS } from "./budgets.ts";

const distAssets = path.resolve(import.meta.dirname, "../web/dist/assets");

const sizes = readdirSync(distAssets)
  .filter((file) => file.endsWith(".js"))
  .map((file) => ({
    bytes: statSync(path.join(distAssets, file)).size,
    file,
  }));

let failed = false;
for (const { bytes, file } of sizes) {
  const rawKib = Math.round(bytes / 1024);
  process.stdout.write(
    `bundle ${file}: ${rawKib} KiB raw (budget ${BUDGETS.bundleRawKib})\n`
  );
  if (rawKib > BUDGETS.bundleRawKib) {
    process.stderr.write(`bundle over budget: ${file} is ${rawKib} KiB raw\n`);
    failed = true;
  }
}
let totalRaw = 0;
for (const { bytes } of sizes) {
  totalRaw += bytes;
}
const totalKib = Math.round(totalRaw / 1024);
process.stdout.write(`bundle total: ${totalKib} KiB raw\n`);
if (totalKib > BUDGETS.bundleRawKib) {
  process.stderr.write(`bundle total over budget: ${totalKib} KiB raw\n`);
  failed = true;
}
if (failed) {
  process.exit(1);
}
