import { createHash } from "node:crypto";

import {
  Console,
  Data,
  Effect,
  FileSystem,
  Path,
  Schedule,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { pins } from "./pins.ts";
import type { Arch, Pin } from "./pins.ts";

class InstallError extends Data.TaggedError("InstallError")<{
  readonly message: string;
}> {}

export const targets = [
  "gh",
  "kubectl",
  "rust",
  "agent-clis",
  "docker-client",
  "ci-tools",
] as const;

const linuxArchitectures = {
  amd64: { cursor: "x64", machine: "x86_64" },
  arm64: { cursor: "arm64", machine: "aarch64" },
} as const;

export const linuxArch = (platform: string, arch: string) => {
  if (platform === "linux" && arch === "x64") {
    return Effect.succeed<Arch>("amd64");
  }
  if (platform === "linux" && arch === "arm64") {
    return Effect.succeed<Arch>("arm64");
  }
  return Effect.fail(
    new InstallError({ message: `Unsupported platform: ${platform}/${arch}` })
  );
};

interface Download {
  readonly url: string;
  readonly sha256: string;
}

export interface Binary extends Download {
  readonly name: string;
  readonly member?: string;
}

const release = <A extends Arch>(
  pin: Pin<A>,
  arch: A,
  url: string
): Download => ({
  sha256: pin.sha256[arch],
  url,
});

const githubRelease = (repo: string, version: string, file: string) =>
  `https://github.com/${repo}/releases/download/v${version}/${file}`;

const kubectlBinary = <A extends Arch>(pin: Pin<A>, arch: A): Binary => ({
  ...release(
    pin,
    arch,
    `https://dl.k8s.io/release/v${pin.version}/bin/linux/${arch}/kubectl`
  ),
  name: "kubectl",
});

export const verifySha256 = Effect.fnUntraced(function* verifySha256(
  file: string,
  expected: string,
  label = file
) {
  const fs = yield* FileSystem.FileSystem;
  const hash = createHash("sha256");
  yield* fs.stream(file).pipe(
    Stream.runForEach((bytes) =>
      Effect.sync(() => {
        hash.update(bytes);
      })
    )
  );
  const actual = hash.digest("hex");
  if (actual !== expected) {
    return yield* new InstallError({
      message: `SHA-256 mismatch for ${label}: expected ${expected}, got ${actual}`,
    });
  }
});

const download = Effect.fnUntraced(function* download(
  asset: Download,
  file: string
) {
  const fs = yield* FileSystem.FileSystem;
  const failed = (cause: unknown) =>
    new InstallError({
      message: `Download failed for ${asset.url}: ${String(cause)}`,
    });
  yield* Effect.gen(function* downloadAttempt() {
    const response = yield* Effect.tryPromise({
      catch: failed,
      try: (signal) => fetch(asset.url, { signal }),
    });
    const { body } = response;
    if (!(response.ok && body)) {
      if (body) {
        yield* Effect.tryPromise({ catch: failed, try: () => body.cancel() });
      }
      return yield* failed(`HTTP ${response.status}`);
    }
    yield* Stream.fromReadableStream({
      evaluate: () => body,
      onError: failed,
    }).pipe(Stream.run(fs.sink(file, { flag: "w" })));
  }).pipe(
    Effect.timeout("180 seconds"),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 3 }),
    Effect.mapError((error) =>
      error instanceof InstallError ? error : failed(error)
    )
  );
  yield* verifySha256(file, asset.sha256, asset.url);
});

const checkExit = (command: string, args: readonly string[], code: number) =>
  code === 0
    ? Effect.void
    : Effect.fail(
        new InstallError({
          message: `${[command, ...args].join(" ")} exited with status ${code}`,
        })
      );

const run = Effect.fnUntraced(function* run(
  command: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(command, [...args], {
      stderr: "inherit",
      stdout: "inherit",
    })
  );
  yield* checkExit(command, args, code);
});

const output = Effect.fnUntraced(function* output(
  command: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(command, [...args], { stderr: "inherit" })
  );
  const { code, stdout } = yield* Effect.all(
    {
      code: handle.exitCode,
      stdout: handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
    },
    { concurrency: "unbounded" }
  );
  yield* checkExit(command, args, code);
  return stdout.trimEnd();
}, Effect.scoped);

const extract = (
  archive: string,
  directory: string,
  members: readonly string[] = []
) => run("tar", ["-xzf", archive, "-C", directory, ...members]);

export const installBinaries = Effect.fnUntraced(function* installBinaries(
  binaries: readonly Binary[],
  bindir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "fetch-pinned-" });
  const files = yield* Effect.all(
    binaries.map((binary) => {
      const file = path.join(work, `${binary.name}.download`);
      return download(binary, file).pipe(Effect.as({ binary, file }));
    }),
    { concurrency: "unbounded" }
  );

  yield* fs.makeDirectory(bindir, { recursive: true });
  for (const { binary, file } of files) {
    let source = file;
    if (binary.member) {
      const directory = path.join(work, binary.name);
      yield* fs.makeDirectory(directory);
      yield* extract(file, directory, [binary.member]);
      source = path.join(directory, binary.member);
    }
    yield* run("install", [
      "-m",
      "0755",
      source,
      path.join(bindir, binary.name),
    ]);
  }
}, Effect.scoped);

const installGh = Effect.fnUntraced(function* installGh(
  arch: Arch,
  bindir: string
) {
  const path = yield* Path.Path;
  const { gh } = pins;
  const name = `gh_${gh.version}_linux_${arch}`;
  yield* installBinaries(
    [
      {
        ...release(
          gh,
          arch,
          githubRelease("cli/cli", gh.version, `${name}.tar.gz`)
        ),
        member: `${name}/bin/gh`,
        name: "gh",
      },
    ],
    bindir
  );
  yield* run(path.join(bindir, "gh"), ["--version"]);
});

const installKubectl = Effect.fnUntraced(function* installKubectl(
  arch: Arch,
  bindir: string
) {
  const path = yield* Path.Path;
  yield* installBinaries([kubectlBinary(pins.kubectl, arch)], bindir);
  yield* run(path.join(bindir, "kubectl"), ["version", "--client"]);
});

const installRust = Effect.fnUntraced(function* installRust(arch: Arch) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { RUSTUP_HOME, CARGO_HOME } = process.env;
  if (!(RUSTUP_HOME && CARGO_HOME)) {
    return yield* new InstallError({
      message: "RUSTUP_HOME and CARGO_HOME must be set",
    });
  }
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "fetch-pinned-" });
  const rustup = path.join(work, "rustup-init");
  const triple = `${linuxArchitectures[arch].machine}-unknown-linux-gnu`;
  yield* download(
    release(
      pins.rustup,
      arch,
      `https://static.rust-lang.org/rustup/archive/${pins.rustup.version}/${triple}/rustup-init`
    ),
    rustup
  );
  yield* fs.chmod(rustup, 0o755);
  yield* run(rustup, [
    "-y",
    "--no-modify-path",
    "--profile",
    "minimal",
    "--default-toolchain",
    pins.rust.version,
  ]);
  yield* run("chown", ["-R", "1000:1000", RUSTUP_HOME, CARGO_HOME]);
  yield* run(path.join(CARGO_HOME, "bin", "cargo"), ["--version"]);
}, Effect.scoped);

const installAgentClis = Effect.fnUntraced(function* installAgentClis(
  arch: Arch,
  bindir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { codex, claude, opencode, cursorAgent } = pins;
  yield* run("npm", [
    "install",
    "-g",
    ...[codex, claude, opencode].map(
      ({ packageName, version }) => `${packageName}@${version}`
    ),
  ]);
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "fetch-pinned-" });
  const archive = path.join(work, "cursor-agent.tar.gz");
  const cursorArch = linuxArchitectures[arch].cursor;
  yield* download(
    release(
      cursorAgent,
      arch,
      `https://downloads.cursor.com/lab/${cursorAgent.version}/linux/${cursorArch}/agent-cli-package.tar.gz`
    ),
    archive
  );
  const directory = "/opt/cursor-agent";
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* extract(archive, directory);
  const binary = path.join(bindir, "cursor-agent");
  yield* fs.makeDirectory(bindir, { recursive: true });
  yield* fs.remove(binary, { force: true });
  yield* fs.symlink(
    path.join(directory, "dist-package", "cursor-agent"),
    binary
  );
  for (const command of ["codex", "claude", "opencode", binary]) {
    yield* run(command, ["--version"]);
  }
}, Effect.scoped);

const installDockerClient = Effect.fnUntraced(function* installDockerClient(
  arch: Arch,
  bindir: string
) {
  const path = yield* Path.Path;
  const { docker, compose, buildx } = pins;
  const { machine } = linuxArchitectures[arch];
  // The daemon lives in a separate guest; extract only the client binary.
  yield* installBinaries(
    [
      {
        ...release(
          docker,
          arch,
          `https://download.docker.com/linux/static/stable/${machine}/docker-${docker.version}.tgz`
        ),
        member: "docker/docker",
        name: "docker",
      },
    ],
    bindir
  );
  yield* installBinaries(
    [
      {
        ...release(
          compose,
          arch,
          githubRelease(
            "docker/compose",
            compose.version,
            `docker-compose-linux-${machine}`
          )
        ),
        name: "docker-compose",
      },
      {
        ...release(
          buildx,
          arch,
          githubRelease(
            "docker/buildx",
            buildx.version,
            `buildx-v${buildx.version}.linux-${arch}`
          )
        ),
        name: "docker-buildx",
      },
    ],
    "/usr/local/lib/docker/cli-plugins"
  );

  const cli = path.join(bindir, "docker");
  const dockerVersion = yield* output(cli, ["--version"]);
  yield* Console.log(dockerVersion);
  yield* run(cli, ["compose", "version"]);
  const buildxVersion = yield* output(cli, ["buildx", "version"]);
  yield* Console.log(buildxVersion);
  if (!dockerVersion.startsWith(`Docker version ${docker.version}, `)) {
    return yield* new InstallError({ message: "Docker CLI version mismatch" });
  }
  if (
    (yield* output(cli, ["compose", "version", "--short"])) !== compose.version
  ) {
    return yield* new InstallError({
      message: "Docker Compose version mismatch",
    });
  }
  if (
    !buildxVersion.startsWith(`github.com/docker/buildx v${buildx.version} `)
  ) {
    return yield* new InstallError({ message: "Buildx version mismatch" });
  }
});

const installCiTools = Effect.fnUntraced(function* installCiTools(
  arch: Arch,
  bindir: string
) {
  if (arch !== "amd64") {
    return yield* new InstallError({
      message: "ci-tools supports linux x86_64 only",
    });
  }
  const path = yield* Path.Path;
  const { kubectlCi, shellcheck, gitleaks, actionlint, zizmor, hadolint } =
    pins;
  const fromGitHub = (pin: Pin<"amd64">, repo: string, file: string) =>
    release(pin, arch, githubRelease(repo, pin.version, file));

  yield* installBinaries(
    [
      kubectlBinary(kubectlCi, arch),
      {
        ...fromGitHub(
          shellcheck,
          "koalaman/shellcheck",
          `shellcheck-v${shellcheck.version}.linux.x86_64.tar.gz`
        ),
        member: `shellcheck-v${shellcheck.version}/shellcheck`,
        name: "shellcheck",
      },
      {
        ...fromGitHub(
          gitleaks,
          "gitleaks/gitleaks",
          `gitleaks_${gitleaks.version}_linux_x64.tar.gz`
        ),
        member: "gitleaks",
        name: "gitleaks",
      },
      {
        ...fromGitHub(
          actionlint,
          "rhysd/actionlint",
          `actionlint_${actionlint.version}_linux_amd64.tar.gz`
        ),
        member: "actionlint",
        name: "actionlint",
      },
      {
        ...fromGitHub(
          zizmor,
          "zizmorcore/zizmor",
          "zizmor-x86_64-unknown-linux-gnu.tar.gz"
        ),
        member: "zizmor",
        name: "zizmor",
      },
      {
        ...fromGitHub(hadolint, "hadolint/hadolint", "hadolint-linux-x86_64"),
        name: "hadolint",
      },
    ],
    bindir
  );

  const binary = (name: string) => path.join(bindir, name);
  yield* run(binary("kubectl"), ["version", "--client"]);
  const shellcheckVersion = yield* output(binary("shellcheck"), ["--version"]);
  yield* Console.log(shellcheckVersion.split("\n")[1] ?? "");
  yield* run(binary("gitleaks"), ["version"]);
  const actionlintVersion = yield* output(binary("actionlint"), ["--version"]);
  yield* Console.log(actionlintVersion.split("\n")[0] ?? "");
  yield* run(binary("zizmor"), ["--version"]);
  yield* run(binary("hadolint"), ["--version"]);
});

const installers = {
  "agent-clis": installAgentClis,
  "ci-tools": installCiTools,
  "docker-client": installDockerClient,
  gh: installGh,
  kubectl: installKubectl,
  rust: installRust,
};

export const installTargets = Effect.fnUntraced(function* installTargets(
  selected: readonly (typeof targets)[number][],
  bindir: string
) {
  const arch = yield* linuxArch(process.platform, process.arch);
  const path = yield* Path.Path;
  const directory = path.resolve(bindir);
  for (const target of new Set(selected)) {
    yield* installers[target](arch, directory);
  }
});
