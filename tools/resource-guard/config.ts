import { writeSync } from "node:fs";

import { Effect, Result, Schema } from "effect";

export const GIB = 1024 ** 3;
export const REFUSED = 75;
export const DEFAULT_PATH = "/bin:/usr/bin";
export const LOCK_OWNER_ENV = "WORK_BUILD_LOCK_OWNER";

export const tools = [
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "uv",
  "cargo",
  "make",
  "docker",
  "depot",
] as const;
export const ToolSchema = Schema.Literals(tools);
export type Tool = typeof ToolSchema.Type;
export type Environment = Readonly<NodeJS.ProcessEnv>;
export const ModeSchema = Schema.Literals(["run", "build"]);
export type Mode = typeof ModeSchema.Type;

const PositiveNumber = Schema.Finite.check(Schema.isGreaterThan(0));
const isPositive = Schema.is(PositiveNumber);
const ConfigSchema = Schema.Struct({
  graceSeconds: PositiveNumber,
  lockPath: Schema.String,
  path: Schema.String,
  pollSeconds: PositiveNumber,
  startBytes: PositiveNumber,
  stopBytes: PositiveNumber,
});
export type Config = typeof ConfigSchema.Type;

export const enabled = (env: Environment): boolean =>
  env.WORK_RESOURCE_GUARD === "1" && env.WORK_RESOURCE_SCOPE === "work";

export const scratchEnvironment = (env: Environment): NodeJS.ProcessEnv => {
  const scratch = enabled(env) ? env.WORK_SCRATCH_DIR : undefined;
  return scratch
    ? { ...env, TEMP: scratch, TMP: scratch, TMPDIR: scratch }
    : { ...env };
};

const positive = (env: Environment, key: string, fallback: number) => {
  const raw = env[key]?.trim().replaceAll(/(?<=\d)_(?=\d)/gu, "");
  if (raw === undefined) {
    return Effect.succeed(fallback);
  }
  const value = /^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(raw)
    ? Number(raw)
    : Number.NaN;
  return isPositive(value)
    ? Effect.succeed(value)
    : Effect.fail(new RangeError("invalid guard configuration"));
};

export const decodeConfigFromEnv = Effect.fnUntraced(
  function* decodeConfigFromEnv(env: Environment, mode: Mode = "build") {
    const startGiB = yield* mode === "run"
      ? positive(env, "WORK_SERVER_START_GIB", 22)
      : positive(env, "WORK_GUARD_START_GIB", 25);
    const stopGiB = yield* positive(env, "WORK_GUARD_STOP_GIB", 20);
    const startBytes = Math.trunc(startGiB * GIB);
    const stopBytes = Math.trunc(stopGiB * GIB);
    if (
      !isPositive(startBytes) ||
      !isPositive(stopBytes) ||
      startBytes <= stopBytes
    ) {
      return yield* Effect.fail(new RangeError("invalid guard watermarks"));
    }
    return {
      graceSeconds: yield* positive(env, "WORK_GUARD_GRACE_SECONDS", 5),
      lockPath: env.WORK_BUILD_LOCK ?? "/data/.work-build.lock",
      path: env.WORK_GUARD_PATH ?? "/data",
      pollSeconds: yield* positive(env, "WORK_GUARD_POLL_SECONDS", 2),
      startBytes,
      stopBytes,
    } satisfies Config;
  }
);

export const configFromEnv = (
  env: Environment,
  mode: Mode = "build"
): Config => {
  const result = Effect.runSync(Effect.result(decodeConfigFromEnv(env, mode)));
  if (Result.isFailure(result)) {
    throw result.failure;
  }
  return result.success;
};

export const log = (message: string): void => {
  try {
    writeSync(2, `[work-resource-guard] ${message}\n`);
  } catch {
    // Diagnostics must not prevent process cleanup.
  }
};

const readonlyByTool: Partial<Record<Tool, readonly string[]>> = {
  bun: ["help"],
  cargo: ["help", "version", "metadata", "locate-project"],
  depot: ["help", "version"],
  docker: ["help", "version", "info", "inspect", "ps", "images"],
  npm: ["help", "view", "info", "list", "ls"],
  pnpm: ["help", "view", "info", "list", "ls", "why"],
  yarn: ["help", "info", "list", "why"],
};

const readonlyDepot = (args: readonly string[]): boolean => {
  const [first, second, third] = args;
  const last = args.at(-1);
  if (
    (last === "-h" || last === "--help") &&
    args.slice(0, -1).every((arg) => !arg.startsWith("-"))
  ) {
    return true;
  }
  if (
    (first === "list" || first === "ls") &&
    ["builds", "projects", "jobs"].some((arg) => arg === second)
  ) {
    return true;
  }
  if (first !== "ci") {
    return false;
  }
  if (
    (second === "artifacts" && third === "list") ||
    ["diagnose", "status", "summary", "metrics"].some((arg) => arg === second)
  ) {
    return true;
  }
  return (
    second === "logs" &&
    !args
      .slice(2)
      .some(
        (arg) =>
          ["--follow", "-f", "--output-file"].some(
            (flag) => flag === arg.split("=", 1)[0]
          ) ||
          (arg.startsWith("-") && !arg.startsWith("--") && arg !== "-o")
      )
  );
};

export const readonlyCommand = (
  tool: Tool,
  args: readonly string[]
): boolean => {
  const [first, second] = args;
  return (
    (tool === "depot" && readonlyDepot(args)) ||
    (first !== undefined &&
      ((args.length === 1 &&
        ["--version", "-v", "-V", "--help", "-h"].includes(first)) ||
        (readonlyByTool[tool]?.includes(first) ?? false) ||
        ((tool === "npm" || tool === "pnpm") &&
          first === "config" &&
          second === "get") ||
        (tool === "bun" && first === "pm" && second === "ls")))
  );
};

const optionTokens = (options: string): string[] | undefined => {
  const tokens: string[] = [];
  let quote: "'" | '"' | undefined;
  let word = "";
  let started = false;
  for (let i = 0; i < options.length; i += 1) {
    const char = options.charAt(i);
    if (quote === undefined && " \t\r\n".includes(char)) {
      if (started) {
        tokens.push(word);
      }
      word = "";
      started = false;
      continue;
    }
    started = true;
    if (char === quote) {
      quote = undefined;
    } else if (quote === undefined && (char === "'" || char === '"')) {
      quote = char;
    } else if (char === "\\" && quote !== "'") {
      const next = options[(i += 1)];
      if (next === undefined) {
        return undefined;
      }
      word +=
        quote === '"' && next !== '"' && next !== "\\" ? `\\${next}` : next;
    } else {
      word += char;
    }
  }
  if (quote !== undefined) {
    return undefined;
  }
  if (started) {
    tokens.push(word);
  }
  return tokens;
};

export const buildEnvironment = (env: Environment): NodeJS.ProcessEnv => {
  const result: NodeJS.ProcessEnv = {
    ...scratchEnvironment(env),
    CARGO_BUILD_JOBS: env.CARGO_BUILD_JOBS ?? "2",
  };
  const options = env.NODE_OPTIONS ?? "";
  const tokens = optionTokens(options);
  if (
    tokens &&
    !tokens.some((token) =>
      ["--max-old-space-size", "--max_old_space_size"].some(
        (flag) => flag === token.split("=", 1)[0]
      )
    )
  ) {
    result.NODE_OPTIONS = `${options} --max-old-space-size=3072`.trimStart();
  }
  return result;
};
