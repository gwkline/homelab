// @effect-diagnostics asyncFunction:off -- native fetch boundary
import { setTimeout as delay } from "node:timers/promises";

export const destination = (value?: string): URL | undefined => {
  try {
    const url = new URL(value ?? "");
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash
    ) {
      return url;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export const createSender = (url: URL, retryDelayMs = 250) =>
  async function send(message: string, retries = 2): Promise<boolean> {
    try {
      const response = await fetch(url, {
        body: message,
        headers: { "content-type": "text/plain; charset=utf-8" },
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(2000),
      });
      if (response.body) {
        await response.body.cancel();
      }
      if (response.ok) {
        return true;
      }
      if (
        response.status < 500 &&
        response.status !== 429 &&
        response.status !== 408
      ) {
        return false;
      }
    } catch {
      // Connection failures and timeouts are retryable.
    }
    if (retries === 0) {
      return false;
    }
    await delay(retryDelayMs);
    return send(message, retries - 1);
  };
