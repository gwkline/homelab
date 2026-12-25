// Repo-wide oxfmt config: Ultracite's canonical oxfmt preset (printWidth 80,
// double quotes, semicolons, sorted imports).
import preset from "ultracite/oxfmt";

export default {
  ...preset,
  ignorePatterns: [
    ...(preset.ignorePatterns ?? []),
    "deploy/photos/base/check-media.mjs",
    "deploy/policies/base/egress-canary.mjs",
    "deploy/work-t3code-desktop/base/work-vm-client.mjs",
  ],
};
