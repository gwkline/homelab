// rule: no-sync-decode
import { Schema } from "effect";

export const decode = Schema.decodeUnknownSync(Schema.String);
