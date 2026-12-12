import { Logger, References } from "effect";

// Effect hands the logger a list of messages; the collector wants the single
// string the services log, so extra values are joined rather than nested.
const messageText = (message: unknown): string =>
  Array.isArray(message) ? message.join(" ") : String(message);

// Effect logs carry a message plus annotations; the collector reads one JSON
// object per line. The sink is injected so tests and alternate transports do
// not need stdout, and so the logger itself stays free of I/O.
export const makeJsonLogger = (
  sink: (line: string) => void
): Logger.Logger<unknown, void> =>
  Logger.make(({ date, fiber, logLevel, message }) => {
    sink(
      `${JSON.stringify({
        level: logLevel.toLowerCase(),
        msg: messageText(message),
        time: date.toISOString(),
        ...fiber.getRef(References.CurrentLogAnnotations),
      })}\n`
    );
  });
