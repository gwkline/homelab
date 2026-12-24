import { writeSync } from "node:fs";

import { Effect } from "effect";

// Not process.stdout/stderr: creating those streams makes a piped descriptor
// non-blocking, and hermes would inherit that across execve.
const line = (descriptor: 1 | 2) => (text: string) =>
  Effect.sync(() => {
    writeSync(descriptor, `${text}\n`);
  });

export const out = line(1);
export const err = line(2);
