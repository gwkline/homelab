import { Effect, Schema } from "effect";

export class PanelOriginError extends Schema.TaggedError<PanelOriginError>()(
  "PanelOriginError",
  { message: Schema.String }
) {}

export const normalizePanelOrigin = (
  value?: string
): Effect.Effect<string, Error> => {
  if (value === undefined || value === "") {
    return Effect.succeed("");
  }

  return Effect.try({
    catch: () =>
      new PanelOriginError({
        message: "VITE_PANEL_ORIGIN must be a valid bare HTTPS origin",
      }),
    try: () => new URL(value),
  }).pipe(
    Effect.flatMap((url) =>
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
        ? Effect.succeed(url.origin)
        : Effect.fail(
            new PanelOriginError({
              message: "VITE_PANEL_ORIGIN must be a bare HTTPS origin",
            })
          )
    )
  );
};
