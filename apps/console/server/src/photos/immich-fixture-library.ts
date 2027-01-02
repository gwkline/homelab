// The photos, owners and albums the in-memory Immich serves.
export const fixtureId = (kind: "album" | "asset", n: number) =>
  `${kind === "album" ? "a" : "b"}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const fixtureUser = "c0000000-0000-4000-8000-000000000001";
// Added to a shared album by someone else, so its owner alone may change it.
const othersAsset = fixtureId("asset", 5);

const subjects = [
  ["beach-morning", "Lisbon", "Portugal", "Y3gKJZZ3eHePeIiFd3iHeYePdfdY"],
  ["garden-lunch", "Utrecht", "Netherlands", "48gJNYx3eHePeIeFeHiHeYePhQin"],
  ["mountain-trail", "Chamonix", "France", "o6cJTY53eHePd4iFeHiHeYhwigin"],
  [
    "birthday-candles",
    "Austin",
    "United States",
    "oQkKPY53eHePd4eFeHiHeXePdfhY",
  ],
] as const;

const days = ["2026-12-20", "2026-12-12", "2026-11-28", "2026-10-03"];

export const makeAsset = (index: number) => {
  const [subject, city, country, thumbhash] =
    subjects[index % subjects.length] ?? subjects[0];
  const video = index === 2;
  const day = days[Math.min(Math.floor(index / 6), days.length - 1)];
  const minute = String(59 - (index % 60)).padStart(2, "0");
  return {
    duration: video ? 12_000 : null,
    exifInfo: {
      city,
      country,
      description: index === 0 ? "First light over the water" : null,
      exposureTime: "1/250",
      fNumber: 1.8,
      fileSizeInByte: 2_400_000 + index * 1000,
      iso: 100,
      make: "Fixture",
      model: "Pocket 4",
    },
    height: 900,
    id: fixtureId("asset", index + 1),
    isEdited: index === 3,
    isFavorite: index % 7 === 0,
    localDateTime: `${day}T10:${minute}:00.000Z`,
    originalFileName: `${subject}-${index + 1}.${video ? "mp4" : "jpg"}`,
    originalMimeType: video ? "video/mp4" : "image/jpeg",
    ownerId:
      fixtureId("asset", index + 1) === othersAsset
        ? "c0000000-0000-4000-8000-000000000002"
        : fixtureUser,
    thumbhash: video ? null : thumbhash,
    type: video ? "VIDEO" : "IMAGE",
    width: 1200,
  };
};

export const albumMembers = new Map([
  [fixtureId("album", 1), [1, 2, 3, 5, 9].map((n) => fixtureId("asset", n))],
  [fixtureId("album", 2), [4, 8].map((n) => fixtureId("asset", n))],
  [fixtureId("album", 3), []],
]);

const albumNames = ["Family", "Summer trips", "New album"];

export const albumBody = (id: string) => {
  const index = [...albumMembers.keys()].indexOf(id);
  const members = albumMembers.get(id) ?? [];
  return {
    albumName: albumNames[index],
    albumThumbnailAssetId: members[0] ?? null,
    assetCount: members.length,
    description: index === 0 ? "Pictures everyone added" : "",
    id,
    ...(members.length === 0
      ? {}
      : {
          endDate: "2026-12-20T10:00:00.000Z",
          startDate: "2026-10-03T10:00:00.000Z",
        }),
  };
};

export const picture = (index: number) => {
  const hue = (index * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 900" width="1200" height="900"><rect width="1200" height="900" fill="hsl(${hue},55%,62%)"/><circle cx="900" cy="230" r="110" fill="hsl(${(hue + 40) % 360},80%,82%)"/><path d="M0 720 330 390l240 250 190-170 440 430H0z" fill="hsl(${(hue + 200) % 360},35%,32%)"/><text x="60" y="110" font-family="sans-serif" font-size="72" fill="#111">Fixture ${index + 1}</text></svg>`;
};

export type FixtureAsset = ReturnType<typeof makeAsset>;
