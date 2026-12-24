import { Effect, Logger as EffectLogger, References } from "effect";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, string | number | boolean | null>;

// The port the services' Promise-based code logs through, and tests record.
export interface Logger {
  debug: (msg: string, fields?: LogFields) => void;
  info: (msg: string, fields?: LogFields) => void;
  warn: (msg: string, fields?: LogFields) => void;
  error: (msg: string, fields?: LogFields) => void;
}

// Effect hands the logger a list of messages; the collector wants the single
// string the services log, so extra values are joined rather than nested.
const messageText = (message: unknown): string =>
  Array.isArray(message) ? message.join(" ") : String(message);

// Effect logs carry a message plus annotations; the collector reads one JSON
// object per line. The sink is injected so tests and alternate transports do
// not need stdout, and so the logger itself stays free of I/O.
export const makeJsonLogger = (
  sink: (line: string) => void
): EffectLogger.Logger<unknown, void> =>
  EffectLogger.make(({ date, fiber, logLevel, message }) => {
    sink(
      `${JSON.stringify({
        level: logLevel.toLowerCase(),
        msg: messageText(message),
        time: date.toISOString(),
        ...fiber.getRef(References.CurrentLogAnnotations),
      })}\n`
    );
  });

// Callers pass only metadata (ids, counts, states), never payloads, document
// content, or query text unless KNOWLEDGE_LOG_QUERIES opts in. Debug lines
// fall below Effect's default minimum level and are dropped.
export const createJsonLogger = (
  sink: (line: string) => void = (line) => {
    process.stdout.write(line);
  }
): Logger => {
  const loggers = new Set([makeJsonLogger(sink)]);
  const emit =
    (log: (msg: string) => Effect.Effect<void>) =>
    (msg: string, fields?: LogFields): void => {
      Effect.runSync(
        log(msg).pipe(
          Effect.annotateLogs({ ...fields }),
          Effect.provideService(EffectLogger.CurrentLoggers, loggers)
        )
      );
    };
  return {
    debug: emit(Effect.logDebug),
    error: emit(Effect.logError),
    info: emit(Effect.logInfo),
    warn: emit(Effect.logWarning),
  };
};
