// @effect-diagnostics asyncFunction:off -- native fetch boundary
import { Schema } from "effect";

export const fetchJson = async <S extends Schema.Decoder<unknown>>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  schema: S
): Promise<S["Type"]> => {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Upstream returned HTTP ${response.status}`);
  }
  const value: unknown = await response.json();
  return Schema.decodeUnknownSync(schema)(value);
};

export const probe = async (
  url: string,
  timeoutMs: number
): Promise<boolean> => {
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(1000, timeoutMs)),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
};
