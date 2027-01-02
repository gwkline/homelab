import { decodeMac } from "./wol-mac-decode.ts";

export const buildMagicPacket = (mac: string): Uint8Array => {
  const address = Uint8Array.from(decodeMac(mac).split(":"), (byte) =>
    Number.parseInt(byte, 16)
  );
  const packet = new Uint8Array(102);
  packet.fill(0xff, 0, 6);
  for (let offset = 6; offset < packet.length; offset += address.length) {
    packet.set(address, offset);
  }
  return packet;
};
