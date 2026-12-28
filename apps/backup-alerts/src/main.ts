import { createReceiver } from "./receiver.ts";
import { createSender, destination } from "./transport.ts";

const url = destination(process.env.NOTIFY_URL);
const hours = Number(process.env.REMINDER_HOURS ?? 24);
if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
  throw new Error("REMINDER_HOURS must be between 1 and 168");
}

createReceiver({
  reminderMs: hours * 3_600_000,
  send: url && createSender(url),
}).listen(9093, "127.0.0.1");
