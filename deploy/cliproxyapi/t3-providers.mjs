#!/usr/bin/env node
// Adds the hub providers to this machine's T3 settings. Existing entries win.
// T3 watches the file, so a running server picks them up without a restart.
import {
  copyFileSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const home = process.env.T3CODE_HOME || path.join(homedir(), ".t3");
const file = path.join(home, "userdata", "settings.json");
const provider = (driver, displayName, launcher, config = {}) => ({
  config: { ...config, binaryPath: `/opt/cliproxyapi/bin/${launcher}` },
  displayName,
  driver,
  enabled: true,
});
// T3 calls this "Use existing CLI": our launcher, not a Codex that T3 signs in.
const existing = { setupMode: "existing" };
const hubProviders = {
  claude_hub_personal: provider(
    "claudeAgent",
    "Claude Personal (hub)",
    "claude-personal"
  ),
  claude_hub_work: provider("claudeAgent", "Claude Work (hub)", "claude-work"),
  codex_hub_personal: provider(
    "codex",
    "Codex Personal (hub)",
    "codex-personal",
    existing
  ),
  codex_hub_work: provider("codex", "Codex Work (hub)", "codex-work", existing),
};

const settings = JSON.parse(readFileSync(file, "utf-8"));
const current = settings.providerInstances ?? {};
const added = Object.keys(hubProviders).filter(
  (id) => !Object.hasOwn(current, id)
);
if (added.length > 0) {
  settings.providerInstances = { ...hubProviders, ...current };
  copyFileSync(file, `${file}.before-hub`);
  const next = `${file}.hub-tmp`;
  writeFileSync(next, `${JSON.stringify(settings, null, 2)}\n`, {
    mode: statSync(file).mode,
  });
  renameSync(next, file);
}
console.log(added.length > 0 ? `added ${added.join(", ")}` : "already set up");
