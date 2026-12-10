import { stringify } from "yaml";

import type { NewJobManifest } from "./manifest.ts";

// kubectl reads YAML, so the typed manifest is rendered once, here. The
// library owns quoting: a command with quotes, colons or newlines stays one
// scalar, which is what the old script's hand-written escaping was for.
export const renderManifest = (manifest: NewJobManifest): string =>
  stringify(manifest);
