import { Process } from "@homelab/process/process";
import { DateTime, Effect, FileSystem, Option, Path } from "effect";

import { setupGitAuth } from "../../../tools/workspace/src/auth.ts";
import { decodeSettings } from "../../../tools/workspace/src/config.ts";
import { formatSyncReport } from "../../../tools/workspace/src/report.ts";
import { syncRepos } from "../../../tools/workspace/src/repos.ts";
import { err, out } from "./log.ts";
import { skillsStatusLine } from "./skills-status.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

export interface BootOptions {
  readonly environment: Environment;
  readonly homelabCheckout: string;
  readonly sidecarSource: string;
}

// The process the entrypoint becomes once boot is done.
export interface Handover {
  readonly args: readonly string[];
  readonly command: string;
  readonly environment: Record<string, string>;
}

const CREDENTIAL_LINE = /GH_TOKEN|GITHUB_TOKEN|GIT_ASKPASS|PASSWORD|SECRET/u;
const TRAILING_NEWLINES = /\n+$/u;
const MARKER = "operator:credential-contract";
const CONTRACT = `
<!-- ${MARKER} -->
## Environment contract (operator-managed)
- GH_TOKEN/GITHUB_TOKEN are already set in your environment. NEVER write
  \`export GH_TOKEN=...\` or any token export into terminal commands, scripts,
  .bashrc, or .profile — inline credentials trip the pre-exec security
  scanner and force a human approval every session. The export is redundant.
- gh and git are pre-installed. \`git push\`, \`gh api\` work with zero setup.
- Auth problem? Run \`gh api user -q .login\` (no exports). If it fails,
  report it — token rotation is an operator action.
`;
const SETUP_HELP = `[hermes] No config found in HERMES_HOME.
Run one-time setup:
  kubectl exec -it hermes-0 -n agents -- bash
  hermes setup --portal
Then restart: kubectl rollout restart statefulset hermes -n agents
Idling until configured...`;
const SIDECAR_MANIFESTS = new Set(["package.json", "package-lock.json"]);

const present = (value: string | undefined, fallback: string) =>
  value === undefined || value === "" ? fallback : value;

const isType = (target: string, type: FileSystem.File.Type) =>
  Effect.gen(function* isTypeProgram() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(target).pipe(
      Effect.map((info) => info.type === type),
      Effect.orElseSucceed(() => false)
    );
  });

// GH_TOKEN is injected by the pod; drop any token exports the agent wrote into
// dotfiles (they trip the pre-exec scanner on every session).
const scrubDotfile = (file: string) =>
  Effect.gen(function* scrubDotfileProgram() {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* isType(file, "File"))) {
      return;
    }
    const content = yield* fs.readFileString(file);
    const kept = content
      .split("\n")
      .filter((text) => !CREDENTIAL_LINE.test(text))
      .join("\n")
      .replace(TRAILING_NEWLINES, "");
    if (kept !== content.replace(TRAILING_NEWLINES, "")) {
      yield* fs.writeFileString(file, `${kept}\n`);
      yield* out(`[hermes] scrubbed credential export from ${file}`);
    }
  });

// Surface a missing or rejected token in pod logs (non-fatal).
const checkGitHubToken = (token: string | undefined) =>
  Effect.gen(function* checkGitHubTokenProgram() {
    if (token === undefined || token === "") {
      return yield* err(
        "[hermes] WARNING: GH_TOKEN not set — git push / gh api will fail until secret github-token is wired"
      );
    }
    const runner = yield* Process;
    const login = yield* runner
      .run({ args: ["api", "user", "-q", ".login"], command: "gh" })
      .pipe(
        Effect.map((result) =>
          Option.some(result.exitCode === 0 ? result.stdout.trim() : "")
        ),
        Effect.catch((error) =>
          Effect.succeed(
            error.kind === "spawn" ? Option.none() : Option.some("")
          )
        )
      );
    if (Option.isNone(login)) {
      return;
    }
    yield* login.value === ""
      ? err(
          "[hermes] WARNING: GH_TOKEN present but GitHub rejected it — rotate secret github-token (agents ns)"
        )
      : out(`[hermes] GitHub auth OK (${login.value})`);
  });

// Fast-forward the agent's homelab checkout when it has no local work.
const updateCheckout = (checkout: string) =>
  Effect.gen(function* updateCheckoutProgram() {
    if (!(yield* isType(`${checkout}/.git`, "Directory"))) {
      return;
    }
    const runner = yield* Process;
    const git = (...args: string[]) =>
      runner
        .run({
          args: ["-C", checkout, ...args],
          command: "git",
          timeoutMs: 600_000,
        })
        .pipe(
          Effect.map((result) => result.exitCode === 0),
          Effect.orElseSucceed(() => false)
        );
    yield* git("fetch", "origin", "-q");
    if (!(yield* git("merge", "--ff-only", "origin/main"))) {
      yield* err(
        `[hermes] NOTE: ${checkout} has local work not on origin/main — left untouched`
      );
    }
  });

// SOUL.md is injected into every session, so the credential rule lives there
// too (marker-guarded, idempotent).
const seedContract = (soul: string) =>
  Effect.gen(function* seedContractProgram() {
    const fs = yield* FileSystem.FileSystem;
    const content = yield* fs
      .readFileString(soul)
      .pipe(Effect.orElseSucceed(() => ""));
    if (content.includes(MARKER)) {
      return;
    }
    yield* fs.writeFileString(soul, CONTRACT, { flag: "a" });
    yield* out("[hermes] seeded credential contract into SOUL.md");
  });

const modified = (file: string) =>
  Effect.gen(function* modifiedProgram() {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(file);
    return Option.getOrElse(info.mtime, () => new Date(0)).getTime();
  });

// The photon adapter needs every sidecar source under HERMES_HOME, not just
// node_modules; resync from the plugin tree each boot.
const syncSidecar = (source: string, destination: string) =>
  Effect.gen(function* syncSidecarProgram() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* isType(source, "Directory"))) {
      return;
    }
    yield* fs.makeDirectory(destination, { recursive: true });
    const names = yield* fs.readDirectory(source);
    for (const name of names) {
      if (!(name.endsWith(".mjs") || SIDECAR_MANIFESTS.has(name))) {
        continue;
      }
      const from = path.join(source, name);
      const to = path.join(destination, name);
      // One unreadable file must not stop the others or the pod.
      yield* Effect.gen(function* copyNewer() {
        const stale =
          !(yield* fs.exists(to)) ||
          (yield* modified(from)) > (yield* modified(to));
        if (stale) {
          yield* fs.copyFile(from, to);
        }
      }).pipe(Effect.ignore);
    }
  });

// Per-boot marker: finding the previous one proves state survived the restart.
const probePersistence = (home: string) =>
  Effect.gen(function* probePersistenceProgram() {
    const fs = yield* FileSystem.FileSystem;
    for (const directory of [".claude", ".codex"]) {
      const probe = `${home}/${directory}/.persistence-probe`;
      yield* fs.makeDirectory(`${home}/${directory}`, { recursive: true });
      if (yield* isType(probe, "File")) {
        const previous = yield* fs.readFileString(probe);
        yield* out(
          `[hermes] ${directory}: state persisted across restart (probe from ${previous.trim()})`
        );
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* fs.writeFileString(probe, `${now.slice(0, 19)}Z\n`);
    }
  });

const isConfigured = (hermesHome: string) =>
  Effect.all([
    isType(`${hermesHome}/config.yaml`, "File"),
    isType(`${hermesHome}/config.toml`, "File"),
    isType(`${hermesHome}/.hermes`, "Directory"),
  ]).pipe(Effect.map((found) => found.includes(true)));

const defined = (environment: Environment): Record<string, string> =>
  Object.fromEntries(
    Object.entries(environment).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]]
    )
  );

export const boot = (options: BootOptions) =>
  Effect.gen(function* bootProgram() {
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* decodeSettings(options.environment);
    const auth = yield* setupGitAuth(settings);
    // syncRepos and the checkout update run git with the inherited environment.
    yield* Effect.sync(() => Object.assign(process.env, auth.environment));
    const report = yield* syncRepos(settings);
    for (const text of formatSyncReport(report)) {
      yield* out(text);
    }

    const hermesHome = present(options.environment.HERMES_HOME, "/data/hermes");
    const home = present(options.environment.HOME, "/data/home");
    yield* fs.makeDirectory(hermesHome, { recursive: true });
    yield* fs.makeDirectory(home, { recursive: true });

    yield* scrubDotfile(`${home}/.bashrc`);
    yield* scrubDotfile(`${home}/.profile`);
    yield* checkGitHubToken(options.environment.GH_TOKEN);
    yield* updateCheckout(options.homelabCheckout);
    yield* seedContract(`${hermesHome}/SOUL.md`);
    yield* out(
      yield* skillsStatusLine(`${hermesHome}/skills-sync/status.json`)
    );
    yield* syncSidecar(
      options.sidecarSource,
      `${hermesHome}/photon/sidecar`
    ).pipe(Effect.ignore);
    yield* probePersistence(home);

    const environment = {
      ...defined(options.environment),
      ...auth.environment,
      HERMES_HOME: hermesHome,
    };
    // First boot needs an interactive `hermes setup`; refuse to guess.
    if (!(yield* isConfigured(hermesHome))) {
      yield* err(SETUP_HELP);
      return { args: ["infinity"], command: "sleep", environment };
    }
    const [command = "hermes", ...args] = present(
      options.environment.HERMES_COMMAND,
      "hermes gateway"
    )
      .split(/\s+/u)
      .filter((word) => word !== "");
    return { args, command, environment } satisfies Handover;
  });
