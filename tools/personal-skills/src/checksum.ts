/* eslint-disable no-bitwise -- POSIX cksum is a CRC; the shifts, masks and xor are the algorithm. */
// slop: POSIX cksum is bitwise by definition, so the operators are the code.
// POSIX `cksum`: the CRC and byte count the shell installer recorded in its
// receipts. Keeping the exact value keeps a receipt written by the old tool
// valid for the new one, so a migrated machine stays a no-op.
const table = ((): Uint32Array => {
  const built = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index << 24;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value < 0 ? (value << 1) ^ 0x04_c1_1d_b7 : value << 1;
    }
    built[index] = value >>> 0;
  }
  return built;
})();

export const posixChecksum = (bytes: Uint8Array): string => {
  const { length } = bytes;
  let crc = 0;
  for (const byte of bytes) {
    crc = ((crc << 8) ^ (table[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0;
  }
  let remaining = length;
  while (remaining !== 0) {
    crc =
      ((crc << 8) ^
        (table[((crc >>> 24) ^ (remaining & 0xff)) & 0xff] ?? 0)) >>>
      0;
    remaining = Math.floor(remaining / 256);
  }
  return `${~crc >>> 0}:${length}`;
};
