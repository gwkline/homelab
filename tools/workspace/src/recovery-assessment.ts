import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

type ProbeStatus =
  | "present"
  | "absent"
  | "inaccessible"
  | "timeout"
  | "interrupted"
  | "error"
  | "unverified";

type RecoveryStatus =
  | "recoverable_committed_material"
  | "possible_uncommitted_loss"
  | "evidence_unavailable"
  | "unverified";

interface RecoveryEvidence {
  readonly retainedWorktree?: string;
  readonly git?: {
    readonly directory: string;
    readonly commit: string;
    readonly localRef?: string;
    readonly remoteTrackingRef?: string;
  };
  readonly backupAvailability?: "present" | "absent" | "inaccessible";
  readonly lifecycleMetadata?: string;
  readonly processMetadata?: string;
  readonly lockPath?: string;
  readonly proposedTarget?: string;
  readonly unsavedEvidence?:
    | "dirty_tracked"
    | "ignored_or_untracked"
    | "open_file";
}

type GitProbe =
  | { readonly kind: "commit"; readonly commit: string }
  | { readonly kind: "ref"; readonly ref: string }
  | {
      readonly kind: "ancestor";
      readonly commit: string;
      readonly ref: string;
    };

const gitArgs = (probe: GitProbe): readonly string[] => {
  if (probe.kind === "commit") {
    return ["cat-file", "-e", `${probe.commit}^{commit}`];
  }
  if (probe.kind === "ref") {
    return ["show-ref", "--exists", probe.ref];
  }
  return ["merge-base", "--is-ancestor", probe.commit, probe.ref];
};

const TIMEOUT_MS = 5000;

const errorStatus = (cause: unknown): ProbeStatus => {
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? cause.code
      : undefined;
  if (code === "EACCES" || code === "EPERM") {
    return "inaccessible";
  }
  if (code === "EINTR" || code === "ABORT_ERR") {
    return "interrupted";
  }
  if (code === "ETIMEDOUT") {
    return "timeout";
  }
  return "error";
};

const usablePath = (pathname: string): boolean =>
  path.isAbsolute(pathname) && !pathname.includes("\0");

const pathStatus = (pathname: string | undefined, signal?: AbortSignal) => {
  if (signal?.aborted) {
    return Effect.succeed<ProbeStatus>("interrupted");
  }
  if (pathname === undefined) {
    return Effect.succeed<ProbeStatus>("unverified");
  }
  if (!usablePath(pathname)) {
    return Effect.succeed<ProbeStatus>("error");
  }
  return Effect.tryPromise({
    catch: (cause): ProbeStatus =>
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      cause.code === "ENOENT"
        ? "absent"
        : errorStatus(cause),
    try: () => lstat(pathname),
  }).pipe(
    Effect.match({
      onFailure: (status) => status,
      onSuccess: (): ProbeStatus => "present",
    }),
    Effect.timeoutOrElse({
      duration: TIMEOUT_MS,
      orElse: () => Effect.succeed<ProbeStatus>("timeout"),
    }),
    Effect.map((status) => (signal?.aborted ? "interrupted" : status))
  );
};

const gitStatus = (
  directory: string,
  probe: GitProbe,
  requestedSignal?: AbortSignal
) =>
  Effect.promise<ProbeStatus>((effectSignal) => {
    const { promise, resolve } = Promise.withResolvers<ProbeStatus>();
    const signal =
      requestedSignal === undefined
        ? effectSignal
        : AbortSignal.any([effectSignal, requestedSignal]);
    if (signal?.aborted) {
      resolve("interrupted");
      return promise;
    }
    const child = spawn(
      "git",
      [
        "--no-optional-locks",
        "--no-replace-objects",
        `--git-dir=${directory}`,
        ...gitArgs(probe),
      ],
      {
        env: {
          GIT_ALLOW_PROTOCOL: "",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_SYSTEM: "/dev/null",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
          PATH: process.env["PATH"],
        },
        stdio: "ignore",
      }
    );
    const interrupt = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", interrupt, { once: true });
    let timedOut = false;
    let failure: ProbeStatus | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      interrupt();
    }, TIMEOUT_MS);
    child.on("error", (cause) => {
      failure = errorStatus(cause);
    });
    child.once("close", (code, killedBy) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", interrupt);
      if (timedOut) {
        resolve("timeout");
      } else if (signal?.aborted) {
        resolve("interrupted");
      } else if (failure !== undefined) {
        resolve(failure);
      } else if (killedBy !== null) {
        resolve("interrupted");
      } else if (code === 0) {
        resolve("present");
      } else if (
        (probe.kind === "ref" && code === 2) ||
        (probe.kind === "ancestor" && code === 1)
      ) {
        resolve("absent");
      } else {
        resolve("error");
      }
    });
    return promise;
  });

const refStatus = (
  directory: string,
  commit: string,
  ref: string | undefined,
  prefix: "refs/heads/" | "refs/remotes/",
  signal?: AbortSignal
) => {
  if (ref === undefined) {
    return Effect.succeed<ProbeStatus>("unverified");
  }
  if (!ref.startsWith(prefix) || !/^[a-zA-Z0-9_./-]+$/u.test(ref)) {
    return Effect.succeed<ProbeStatus>("error");
  }
  return gitStatus(directory, { kind: "ref", ref }, signal).pipe(
    Effect.flatMap((status) =>
      status === "present"
        ? gitStatus(directory, { commit, kind: "ancestor", ref }, signal)
        : Effect.succeed(status)
    )
  );
};

const gitEvidence = (git: RecoveryEvidence["git"], signal?: AbortSignal) =>
  Effect.gen(function* probeGitEvidence() {
    if (git === undefined) {
      return {
        localRef: "unverified",
        object: "unverified",
        remoteTrackingRef: "unverified",
      } as const;
    }
    if (
      !usablePath(git.directory) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(git.commit)
    ) {
      return {
        localRef: "unverified",
        object: "error",
        remoteTrackingRef: "unverified",
      } as const;
    }
    const directory = yield* pathStatus(git.directory, signal);
    const object =
      directory === "present"
        ? yield* gitStatus(
            git.directory,
            { commit: git.commit, kind: "commit" },
            signal
          )
        : directory;
    if (object !== "present") {
      return {
        localRef: "unverified",
        object,
        remoteTrackingRef: "unverified",
      } as const;
    }
    const localRef = yield* refStatus(
      git.directory,
      git.commit,
      git.localRef,
      "refs/heads/",
      signal
    );
    const remoteTrackingRef = yield* refStatus(
      git.directory,
      git.commit,
      git.remoteTrackingRef,
      "refs/remotes/",
      signal
    );
    return { localRef, object, remoteTrackingRef };
  });

const unavailable = (status: ProbeStatus): boolean =>
  status === "inaccessible" ||
  status === "timeout" ||
  status === "interrupted" ||
  status === "error";

const backupStatus = (
  availability: RecoveryEvidence["backupAvailability"]
): ProbeStatus => {
  switch (availability) {
    case "present":
    case "absent":
    case "inaccessible": {
      return availability;
    }
    case undefined: {
      return "unverified";
    }
    default: {
      return "error";
    }
  }
};

const limits = [
  "A reachable Git commit does not establish survival of ignored, untracked, dirty, unpushed or open-file data.",
  "An absent directory does not establish that it was clean or irrecoverable.",
  "Local remote-tracking refs are not evidence of current remote availability.",
  "Metadata presence does not verify backup contents, a held lock or a restoration.",
] as const;

const assessItem = (
  item: "item-1" | "item-2",
  evidence: RecoveryEvidence,
  signal?: AbortSignal
) =>
  Effect.gen(function* probeItem() {
    const git = yield* gitEvidence(evidence.git, signal);
    const probes = {
      ...git,
      backup: backupStatus(evidence.backupAvailability),
      lifecycle: yield* pathStatus(evidence.lifecycleMetadata, signal),
      lock: yield* pathStatus(evidence.lockPath, signal),
      process: yield* pathStatus(evidence.processMetadata, signal),
      retainedWorktree: yield* pathStatus(evidence.retainedWorktree, signal),
      target: yield* pathStatus(evidence.proposedTarget, signal),
    } satisfies Record<string, ProbeStatus>;
    const targetCollision = probes.target === "present";
    let status: RecoveryStatus = "unverified";
    if (
      signal?.aborted ||
      probes.backup === "absent" ||
      probes.object === "absent" ||
      Object.values(probes).some(unavailable)
    ) {
      status = "evidence_unavailable";
    } else if (!targetCollision && evidence.unsavedEvidence !== undefined) {
      status = "possible_uncommitted_loss";
    } else if (
      probes.target === "absent" &&
      probes.backup === "present" &&
      probes.retainedWorktree !== "unverified" &&
      probes.lifecycle !== "unverified" &&
      probes.process === "absent" &&
      probes.lock === "absent" &&
      probes.object === "present" &&
      (probes.localRef === "present" || probes.remoteTrackingRef === "present")
    ) {
      status = "recoverable_committed_material";
    }
    return { item, limits, probes, status, targetCollision };
  });

export const assessRecovery = (
  evidence: readonly [RecoveryEvidence, RecoveryEvidence],
  signal?: AbortSignal
) =>
  Effect.all([
    assessItem("item-1", evidence[0], signal),
    assessItem("item-2", evidence[1], signal),
  ]);
