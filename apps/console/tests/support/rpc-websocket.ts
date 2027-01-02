import { vi } from "vitest";

export class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  #binaryType: BinaryType = "blob";
  readyState = FakeWebSocket.CONNECTING;
  readonly send = vi.fn<(data: string) => void>();

  get binaryType() {
    return this.#binaryType;
  }

  set binaryType(value: BinaryType) {
    this.#binaryType = value;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  receiveBinary(frame: ArrayBuffer, conversion: Promise<ArrayBuffer>) {
    const data = this.binaryType === "arraybuffer" ? frame : new Blob([frame]);
    if (data instanceof Blob) {
      vi.spyOn(data, "arrayBuffer").mockReturnValue(conversion);
    }
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

export const stubSocket = (native: FakeWebSocket) => {
  vi.stubGlobal(
    "WebSocket",
    new Proxy(FakeWebSocket, { construct: () => native })
  );
};
