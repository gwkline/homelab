import { Config, ConfigProvider, Effect } from "effect";

export const settings = Effect.runSync(
  Effect.gen(function* () {
    return {
      baseUrl: yield* Config.String("CONSOLE_E2E_URL").pipe(
        Config.withDefault("")
      ),
      fixtureImage: yield* Config.String("CONSOLE_E2E_FIXTURE_IMAGE").pipe(
        Config.withDefault("")
      ),
      login: yield* Config.String("CONSOLE_E2E_LOGIN").pipe(
        Config.withDefault("")
      ),
      nodeName: yield* Config.String("CONSOLE_E2E_WATCH_NODE_NAME").pipe(
        Config.withDefault("")
      ),
      postRestart:
        (yield* Config.String("CONSOLE_E2E_POST_RESTART").pipe(
          Config.withDefault("")
        )) === "1",
      readyFile: yield* Config.String("CONSOLE_E2E_WATCH_READY_FILE").pipe(
        Config.withDefault("")
      ),
    };
  }).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv()
    )
  )
);
