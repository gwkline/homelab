import { fixtureId } from "../../server/src/photos/immich-fixture.ts";

export const columnar = {
  duration: [null],
  fileCreatedAt: ["2027-01-01T03:15:00"],
  id: [fixtureId("asset", 1)],
  isFavorite: [false],
  isImage: [true],
  localOffsetHours: [-3.5],
  ownerId: ["user"],
  ratio: [0.75],
  thumbhash: [null],
};

const invalidDates = ["2024-02-31", "2024-13-01", "2024-00-01", "2024-02-02"];

export const invalidRequests = invalidDates.map(
  (value) => `?timeBucket=${value}`
);

export const invalidBucketLists = [
  ...invalidDates.map((timeBucket) => [{ count: 1, timeBucket }]),
  ...[-1, 1.5].map((count) => [{ count, timeBucket: "2026-12-01" }]),
];

export const outlyingBuckets = (timeBucket: string) => [
  { count: 1, timeBucket: "0000-01-01" },
  { count: 1, timeBucket },
  { count: 2, timeBucket: "10000-12-01" },
];

export const outlyingAsset = ({ pathname }: URL) =>
  Response.json(
    pathname === "/api/users/me"
      ? { id: "user" }
      : {
          ...Object.fromEntries(
            Object.entries(columnar).map(([key, values]) => [
              key,
              [...values, ...values, ...values],
            ])
          ),
          id: [1, 2, 3].map((index) => fixtureId("asset", index)),
          localOffsetHours: [-14.5, 0, 0],
          ratio: [0, 1e300, 1e-300],
        }
  );

const encoded = (column: Record<string, readonly unknown[]>) =>
  JSON.stringify({ ...columnar, ...column });

export const invalidColumnarPayloads = [
  encoded({ ratio: [] }),
  encoded({ ownerId: ["user", "another"] }),
  encoded({ city: [] }),
  encoded({ fileCreatedAt: ["invalid"] }),
  encoded({ ratio: [-0.75] }),
  encoded({ ratio: [0] }).replace('"ratio":[0]', '"ratio":[1e309]'),
  encoded({ localOffsetHours: [-3.5] }).replace(
    '"localOffsetHours":[-3.5]',
    '"localOffsetHours":[1e309]'
  ),
  ...["", "asset"].map((id) => encoded({ id: [id] })),
  ...["2024-02-31T12:00:00Z", "2024-02-29T25:00:00"].map((fileCreatedAt) =>
    encoded({ fileCreatedAt: [fileCreatedAt] })
  ),
  JSON.stringify(
    Object.fromEntries(
      Object.entries(columnar).map(([key, values]) => [
        key,
        [...values, ...values],
      ])
    )
  ),
];

export const thumbhashCases = [
  "Y3gKJZZ3eHePeIiFd3iHeYePdfdY",
  "48gJNYx3eHePeIeFeHiHeYePhQin",
  "Zm8=",
  "Zm9v".repeat(33),
  "not base64!",
  "Zm9=",
  "Zm8==",
  "Zm8",
  42,
];

export const searchWithThumbhash = () => ({
  assets: {
    items: thumbhashCases.map((thumbhash, index) => ({
      id: fixtureId("asset", index + 1),
      isFavorite: false,
      localDateTime: "2026-12-01T15:34:56",
      originalFileName: "fixture.jpg",
      ownerId: "user",
      thumbhash,
      type: "IMAGE",
    })),
    nextCursor: null,
  },
});

export const bucketWithThumbhash = () => ({
  ...Object.fromEntries(
    Object.entries(columnar).map(([key, [value]]) => [
      key,
      thumbhashCases.map(() => value),
    ])
  ),
  id: thumbhashCases.map((_, index) => fixtureId("asset", index + 1)),
  thumbhash: thumbhashCases,
});
