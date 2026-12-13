import { createServer } from "node:net";

import { describe, expect, it } from "vitest";

import { assertPortClosed } from "./production-lifecycle.ts";

describe("production lifecycle port assertion", () => {
  it("accepts a closed loopback port", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => {
      probe.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const address = probe.address();
    if (address === null || typeof address === "string") {
      // slop: a missing ephemeral port makes this harness invalid
      throw new Error("expected an allocated TCP port");
    }
    const { port } = address;
    await new Promise<void>((resolve) => {
      probe.close(() => {
        resolve();
      });
    });
    await expect(assertPortClosed(port)).resolves.toBeUndefined();
  });

  it("rejects when a listener remains open", async () => {
    const listener = createServer();
    await new Promise<void>((resolve) => {
      listener.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const address = listener.address();
    if (address === null || typeof address === "string") {
      // slop: a missing ephemeral port makes this harness invalid
      throw new Error("expected an allocated TCP port");
    }
    await expect(assertPortClosed(address.port)).rejects.toThrow(
      "listener remains"
    );
    await new Promise<void>((resolve) => {
      listener.close(() => {
        resolve();
      });
    });
  });
});
