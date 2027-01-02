import { Console, Effect } from "effect";

import { run } from "./monitor.ts";
import { makeMonitor } from "./transport.ts";

export const main = (options: Parameters<typeof makeMonitor>[0]) =>
  makeMonitor(options).pipe(
    Effect.flatMap(run),
    Effect.matchCauseEffect({
      onFailure: (cause) => {
        const failure = cause.reasons.find((reason) => reason._tag === "Fail");
        return Console.error(
          "SSD headroom failed:",
          failure?.error ?? "internal"
        ).pipe(Effect.as(1));
      },
      onSuccess: ({ status, notified }) =>
        Console.log(
          "SSD headroom:",
          status,
          notified ? "broker-accepted" : "no-notification"
        ).pipe(Effect.as(0)),
    })
  );

if (import.meta.main) {
  process.exitCode = await Effect.runPromise(
    main({ notifyUrl: process.env.NOTIFY_URL })
  );
}
