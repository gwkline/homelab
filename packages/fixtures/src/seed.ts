// The deterministic source for the fixture world: a 32-bit integer hash
// and an addressable stream of values in [0, 1). No Math.random, no
// clock: two calls give the same world, byte for byte.
export const hashOf = (bucket: number): number => {
  let h = (0x811c_9dc5 ^ Math.imul(bucket, 0x9e37_79b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

// Names fold into the bucket so "cpu" and "memory" streams differ; the
// world's version of `random()`, addressable instead of sequential, so
// a scenario's edits cannot shift the values around them.
export const noiseOf = (stream: string, bucket: number): number =>
  hashOf(bucket ^ Math.imul(stream.length, 0x0100_0193)) / 4_294_967_296;

// A deterministic choice among named options: each step derives from the
// stream and its own index, so generated rows are stable.
export const pickOf = <A>(
  stream: string,
  bucket: number,
  choices: readonly A[]
): A => {
  const index =
    hashOf(bucket ^ Math.imul(stream.length, 0x0100_0193)) % choices.length;
  const chosen = choices[index];
  if (chosen === undefined) {
    // slop: an empty choice list is a broken fixture, not a flow
    throw new Error(`no choice at index ${index}`);
  }
  return chosen;
};
