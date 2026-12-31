import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const APP_ROOT = path.resolve(import.meta.dirname, "../..");

// The console server serves the built web app from web/dist, the same
// artifact production serves, so the suite must exercise a build and not a
// dev bundle. It adds the gallery, which the specs open and production omits.
// Vite rebuilds it in under a second.
const buildWeb = (): void => {
  if (
    // slop: the workflow passes this flag directly to the Playwright entry point
    process.env.CONSOLE_WEB_BUILT === "1" &&
    existsSync(path.join(APP_ROOT, "web/dist"))
  ) {
    return;
  }
  execFileSync("npm", ["run", "build:web"], {
    cwd: APP_ROOT,
    // slop: the build's env is this entry point's own wiring
    env: { ...process.env, VITE_CONSOLE_GALLERY: "true" },
    stdio: "inherit",
  });
};

// slop: Playwright loads globalSetup as the default export
export default buildWeb;
