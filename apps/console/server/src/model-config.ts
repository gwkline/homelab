import { Config, Effect } from "effect";

export interface Endpoint {
  readonly base: string;
  readonly device?: string;
  readonly version?: string;
}

export interface ModelConfig {
  readonly classic: Endpoint;
  readonly current: Endpoint;
  readonly email: Endpoint;
  readonly feedbackPath: string;
}

const setting = (name: string) =>
  Config.String(name).pipe(Config.withDefault(""));

export const modelConfig = Effect.all({
  classic: Effect.all({
    base: setting("CONSOLE_MODELS_VOICE_CLASSIC_URL"),
    device: setting("CONSOLE_MODELS_VOICE_DEVICE"),
    version: setting("CONSOLE_MODELS_VOICE_CLASSIC_VERSION"),
  }),
  current: Effect.all({
    base: setting("CONSOLE_MODELS_VOICE_CURRENT_URL"),
    device: setting("CONSOLE_MODELS_VOICE_DEVICE"),
    version: setting("CONSOLE_MODELS_VOICE_CURRENT_VERSION"),
  }),
  email: Effect.all({ base: setting("CONSOLE_MODELS_EMAIL_URL") }),
  feedbackPath: setting("CONSOLE_MODELS_FEEDBACK_PATH"),
});
