// The marker stays outside the server's writable library. A blank volume
// must never bootstrap itself into a substitute for missing originals.
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { argv, env } from "node:process";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

const verified = (root, expected) => {
  if (!root || !expected || !uuid.test(expected)) {
    return false;
  }
  const volume = lstatSync(root);
  const library = lstatSync(path.join(root, "library"));
  const markerPath = path.join(root, ".photos-volume");
  const marker = lstatSync(markerPath);
  return (
    volume.isDirectory() &&
    library.isDirectory() &&
    library.dev === volume.dev &&
    marker.isFile() &&
    marker.dev === volume.dev &&
    marker.nlink === 1 &&
    marker.size === expected.length + 1 &&
    readFileSync(markerPath, "utf-8") === `${expected}\n`
  );
};

let ready = false;
try {
  ready = verified(argv[2], env.PHOTOS_VOLUME_ID);
} catch {
  // Even filesystem errors can include private paths.
}
if (!ready) {
  console.error("Photos media verification failed. Check the storage mount.");
  process.exitCode = 1;
}
