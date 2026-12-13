import { execFileSync } from "node:child_process";
import path from "node:path";

const APP_ROOT = path.resolve(import.meta.dirname, "../..");

// The console server serves the built web app from web/dist, the same
// artifact production serves, so the suite must exercise that build and
// not a dev bundle. Vite rebuilds it in under a second.
const buildWeb = (): void => {
  execFileSync("npm", ["run", "build:web"], {
    cwd: APP_ROOT,
    stdio: "inherit",
  });
};

// slop: Playwright loads globalSetup as the default export
export default buildWeb;
