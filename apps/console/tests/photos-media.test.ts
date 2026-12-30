// @effect-diagnostics asyncFunction:off
import { afterEach, expect, it, vi } from "vitest";

import { loadPhoto } from "../web/src/photos/photos-media.ts";

const preview = "/preview";
const original = "/original";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const responses = (...statuses: number[]) => {
  const fetch = vi.fn();
  for (const status of statuses) {
    fetch.mockResolvedValueOnce(new Response(null, { status }));
  }
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

it("backs off, recovers, and never requests the original on success", async () => {
  vi.useFakeTimers();
  const fetch = responses(404, 502, 200);
  const result = loadPhoto(preview, original, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(399);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(400);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.runAllTimersAsync();
  expect((await result)?.status).toBe(200);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    preview,
    preview,
    preview,
  ]);
});

it.each([401, 403, 400, 302])(
  "does not retry or fall back on %s",
  async (status) => {
    const fetch = responses(status);
    expect(
      (await loadPhoto(preview, original, new AbortController().signal))?.status
    ).toBe(status);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      preview,
      expect.objectContaining({ mode: "same-origin", redirect: "manual" })
    );
  }
);

it.each(["", original])(
  "only falls back after exhausting missing previews with %s",
  async (path) => {
    vi.useFakeTimers();
    const fetch = responses(404, 404, 404, 200);
    const result = loadPhoto(preview, path, new AbortController().signal);
    await vi.runAllTimersAsync();
    expect((await result)?.status).toBe(path ? 200 : 404);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      path ? [preview, preview, preview, path] : [preview, preview, preview]
    );
  }
);

it("cancels pending and already-aborted requests", async () => {
  vi.useFakeTimers();
  const fetch = responses(404);
  const request = new AbortController();
  const result = loadPhoto(preview, original, request.signal);
  await vi.advanceTimersByTimeAsync(1);
  request.abort();
  await vi.runAllTimersAsync();
  expect(await result).toBeNull();
  expect(await loadPhoto(preview, original, request.signal)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});
