import path from "node:path";

import { Console, Effect, FileSystem, Option, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { InitSettings } from "./init-workspace.ts";
import { installOpencodeAuth } from "./opencode-auth.ts";

const jsonObject = Schema.fromJsonString(Schema.JsonObject, { space: 2 });
const encodeJson = Schema.encodeEffect(jsonObject);

const openCodeConfig = {
  $schema: "https://opencode.ai/config.json",
  permission: {
    bash: { "*": "allow", "rm -rf *": "ask", "sudo *": "deny" },
    edit: "allow",
    external_directory: "allow",
    glob: "allow",
    grep: "allow",
    list: "allow",
    read: "allow",
    webfetch: "allow",
    websearch: "allow",
  },
};

const isType = (
  fs: FileSystem.FileSystem,
  file: string,
  type: FileSystem.File.Type
) =>
  fs.stat(file).pipe(
    Effect.map((info) => info.type === type),
    Effect.orElseSucceed(() => false)
  );

export const linkSkills = Effect.fnUntraced(function* attachSkills(
  settings: InitSettings
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const statusPath = path.join(settings.dataDir, "skills-sync/status.json");
  const status = yield* fs.readFileString(statusPath).pipe(Effect.option);
  if (Option.isNone(status) || !status.value.includes('"ok":true')) {
    yield* Console.error(
      `[t3code] WARNING: skills-sync did not produce a healthy store this boot — running WITHOUT private skills (see ${statusPath})`
    );
    return;
  }
  const directory = path.join(settings.homeDir, ".claude/skills");
  const node = "/usr/local/lib/skills-sync/node";
  const bin = "/usr/local/lib/skills-sync/main.mjs";
  const code = yield* spawner
    .exitCode(
      ChildProcess.make(
        process.env.SKILLS_SYNC_NODE ||
          ((yield* isType(fs, node, "File")) ? node : process.execPath),
        [
          process.env.SKILLS_SYNC_BIN || bin,
          "attach",
          path.join(settings.dataDir, "skills-generated"),
          directory,
        ],
        { stderr: "inherit", stdout: "inherit" }
      )
    )
    .pipe(Effect.orElseSucceed(() => 1));
  if (code !== 0) {
    yield* Console.error(
      `[t3code] WARNING: skills link into ${directory} incomplete`
    );
  }
  yield* Console.log(`[t3code] skills-sync: ${status.value.trimEnd()}`);
});

const trustClaudeProjects = Effect.fnUntraced(function* seedClaudeTrust(
  home: string,
  repos: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const file = path.join(home, ".claude.json");
  const config = yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(jsonObject)),
    Effect.orElseSucceed((): Schema.JsonObject => ({}))
  );
  const projects = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
    config.projects === undefined ? {} : config.projects
  );
  yield* fs.writeFileString(
    file,
    yield* encodeJson({
      ...config,
      projects: {
        ...projects,
        ...Object.fromEntries(
          repos.map((repo) => [repo, { hasTrustDialogAccepted: true }])
        ),
      },
    })
  );
});

const enableOpenCode = Effect.fnUntraced(function* seedOpenCodeProvider(
  home: string
) {
  const fs = yield* FileSystem.FileSystem;
  const directory = path.join(home, ".t3/userdata");
  if (!(yield* isType(fs, directory, "Directory"))) {
    return;
  }
  const file = path.join(directory, "settings.json");
  const raw = yield* fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("{}")
    )
  );
  if (raw.includes('"opencode"')) {
    return;
  }
  const settings = yield* Schema.decodeEffect(jsonObject)(raw);
  const providers = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
    settings.providers === undefined ? {} : settings.providers
  );
  yield* fs.writeFileString(
    file,
    yield* encodeJson({
      ...settings,
      providers: { ...providers, opencode: { enabled: true } },
    })
  );
});

export const configureWorkspace = Effect.fnUntraced(function* configure(
  settings: InitSettings
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const { dataDir, homeDir } = settings;
  const config = path.join(homeDir, ".config/opencode/opencode.json");
  if (!(yield* isType(fs, config, "File"))) {
    yield* fs.makeDirectory(path.dirname(config), { recursive: true });
    yield* fs.writeFileString(config, `${yield* encodeJson(openCodeConfig)}\n`);
  }
  const directory = path.join(dataDir, "repos");
  const names = (yield* fs.readDirectory(directory)).toSorted();
  const repos: string[] = [];
  for (const name of names) {
    const repo = path.join(directory, name);
    if (yield* isType(fs, path.join(repo, ".git"), "Directory")) {
      repos.push(repo);
    }
  }
  yield* trustClaudeProjects(homeDir, repos).pipe(
    Effect.catch(() => Console.error("[t3code] WARN: claude trust seed failed"))
  );
  for (const repo of repos.filter(
    (entry) => !path.basename(entry).startsWith(".")
  )) {
    const absolute = yield* fs.realPath(repo).pipe(Effect.option);
    const code = Option.isNone(absolute)
      ? 1
      : yield* spawner
          .exitCode(
            ChildProcess.make("t3", ["project", "add", absolute.value], {
              stderr: "ignore",
              stdout: "inherit",
            })
          )
          .pipe(Effect.orElseSucceed(() => 1));
    if (code !== 0) {
      yield* Console.log(
        `[workspace] WARN: could not register ${repo} (may already exist)`
      );
    }
  }
  yield* enableOpenCode(homeDir);
  const auth = yield* installOpencodeAuth({
    home: homeDir,
    key: process.env.OPENCODE_API_KEY,
  });
  if (auth === "installed") {
    yield* Console.log(
      "[t3code] opencode auth installed from OPENCODE_API_KEY"
    );
  }
});
