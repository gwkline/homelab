// The clean counterpart to no-effect-run: this file IS an entry point
// by name, and only entries run effects.
import { Effect } from "effect";

Effect.runSync(Effect.void);
