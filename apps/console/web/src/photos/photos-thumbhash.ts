/*! ThumbHash format and reference implementation © 2023 Evan Wallace (MIT).
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE. */

const resolution = 16;
const basis = Array.from({ length: resolution }, (_, pixel) =>
  Array.from({ length: 8 }, (_frequency, frequency) =>
    Math.cos((Math.PI * (pixel + 0.5) * frequency) / resolution)
  )
);

export const decodeThumbhash = (base64: string) => {
  if (base64.length > 48) {
    return null;
  }
  let bytes: Uint8Array;
  // slop: Invalid external base64 throws at the browser API boundary.
  try {
    bytes = Uint8Array.from(
      atob(base64),
      (character) => character.codePointAt(0) ?? 0
    );
  } catch {
    return null;
  }
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0] = bytes;
  const bits = (value: number, offset: number, size: number) =>
    Math.floor(value / 2 ** offset) % 2 ** size;
  const lHeader = b0 + b1 * 256 + b2 * 65_536;
  const color = b3 + b4 * 256;
  const alpha = bits(lHeader, 23, 1) === 1;
  const landscape = bits(color, 15, 1) === 1;
  const long = alpha ? 5 : 7;
  const shortEdge = 3;
  const short = Math.max(shortEdge, bits(color, 0, 3));
  if (short > long) {
    return null;
  }
  let nibble = (alpha ? 6 : 5) * 2;
  const channel = (nx: number, ny: number, dc: number, scale: number) => {
    const terms: { value: number; x: number; y: number }[] = [];
    for (let y = 0; y < ny; y += 1) {
      for (let x = y === 0 ? 1 : 0; x * ny < nx * (ny - y); x += 1) {
        const byte = bytes[Math.floor(nibble / 2)] ?? 0;
        const value = bits(byte, (nibble % 2) * 4, 4) / 7.5 - 1;
        terms.push({ value: value * scale * 2, x, y });
        nibble += 1;
      }
    }
    return (x: number, y: number) =>
      terms.reduce(
        (sum, t) =>
          sum + t.value * (basis[x]?.[t.x] ?? 0) * (basis[y]?.[t.y] ?? 0),
        dc
      );
  };
  const l = channel(
    landscape ? long : short,
    landscape ? short : long,
    bits(lHeader, 0, 6) / 63,
    bits(lHeader, 18, 5) / 31
  );
  const p = channel(
    3,
    3,
    bits(lHeader, 6, 6) / 31.5 - 1,
    (bits(color, 3, 6) / 63) * 1.25
  );
  const q = channel(
    3,
    3,
    bits(lHeader, 12, 6) / 31.5 - 1,
    (bits(color, 9, 6) / 63) * 1.25
  );
  const a = alpha
    ? channel(5, 5, bits(b5, 0, 4) / 15, bits(b5, 4, 4) / 15)
    : () => 1;
  if (bytes.length * 2 < nibble) {
    return null;
  }
  const pixels = new Uint8ClampedArray(resolution * resolution * 4);
  for (let y = 0; y < resolution; y += 1) {
    for (let x = 0; x < resolution; x += 1) {
      const light = l(x, y);
      const blue = light - (2 / 3) * p(x, y);
      const redGreen = q(x, y);
      const red = (3 * light - blue + redGreen) / 2;
      pixels.set(
        [red * 255, (red - redGreen) * 255, blue * 255, a(x, y) * 255],
        (y * resolution + x) * 4
      );
    }
  }
  return pixels;
};

const cache = new Map<string, string | null>();

export const thumbhashUrl = (hash: string | null) => {
  if (hash === null || typeof document === "undefined") {
    return null;
  }
  const cached = cache.get(hash);
  cache.delete(hash);
  const url = cached === undefined ? renderHash(hash) : cached;
  cache.set(hash, url);
  if (cache.size > 192) {
    const oldest = cache.keys().next();
    if (!oldest.done) {
      cache.delete(oldest.value);
    }
  }
  return url;
};

const renderHash = (hash: string) => {
  const pixels = decodeThumbhash(hash);
  if (pixels === null) {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = resolution;
  canvas.height = resolution;
  const context = canvas.getContext("2d");
  if (context === null) {
    return null;
  }
  context.putImageData(new ImageData(pixels, resolution, resolution), 0, 0);
  return canvas.toDataURL();
};
