import { Effect } from "effect";
import { chromium } from "playwright";

import { tryPerfPromise } from "./errors.ts";

/** A headless Chromium closed with the current scope. */
export const browser = Effect.acquireRelease(
  tryPerfPromise(() => chromium.launch()),
  (launched) => Effect.promise(() => launched.close())
);
