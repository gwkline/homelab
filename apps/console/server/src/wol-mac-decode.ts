import { Schema } from "effect";

export const WolMac = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/iu)
);

export const decodeMac = Schema.decodeSync(WolMac);
