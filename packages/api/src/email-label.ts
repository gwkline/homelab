import { Schema } from "effect";

export const EmailLabel = Schema.Literals(["respond", "archive", "mark-read"]);
