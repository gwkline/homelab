// Executed inside the disposable server. Never include response bodies in CI logs.
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const send = (method, path, token, body) => {
  const multipart = body instanceof FormData;
  return fetch(`http://127.0.0.1:2283/api/${path}`, {
    method,
    headers: {
      ...(!multipart && { "Content-Type": "application/json" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    ...(body && { body: multipart ? body : JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
};

const request = async (method, path, token, body, denied) => {
  const response = await send(method, path, token, body);
  if (denied?.includes(response.status)) {
    return;
  }
  if (denied || !response.ok) {
    throw new Error(`Unexpected ${response.status} for ${method} ${path}`);
  }
  if (path.endsWith("/original")) {
    return Buffer.from(await response.arrayBuffer());
  }
  return response.status === 204 ? undefined : response.json();
};

// Generation is asynchronous. Prove the owner's preview exists before a
// denial on the same URL can count as evidence of privacy.
const preview = async (token, path, remaining = 30) => {
  const response = await send("GET", path, token);
  if (response.status === 404 && remaining > 0) {
    await response.body?.cancel();
    await delay(1000);
    return preview(token, path, remaining - 1);
  }
  if (
    response.status !== 200 ||
    !response.headers.get("content-type")?.startsWith("image/")
  ) {
    throw new Error(`Expected preview image, received ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) {
    throw new Error("Empty preview");
  }
  return bytes;
};

const upload = async (token, filename, bytes, previousId) => {
  const form = new FormData();
  const timestamp = new Date().toISOString();
  form.set("fileCreatedAt", timestamp);
  form.set("fileModifiedAt", timestamp);
  form.set("assetData", new Blob([bytes], { type: "image/png" }), filename);
  const { id, status } = await request("POST", "assets", token, form);
  if (!id || status !== (previousId ? "duplicate" : "created")) {
    throw new Error("Unexpected upload result for this library");
  }
  if (previousId && id !== previousId) {
    throw new Error("Retry returned a different photo");
  }
  return id;
};

const readCard = async (token, id, bytes) => {
  const previewPath = `assets/${id}/thumbnail?size=preview`;
  return {
    id,
    bytes,
    path: `assets/${id}/original`,
    previewPath,
    previewBytes: await preview(token, previewPath),
  };
};

const loadCard = async (token, name, kind, originalId) => {
  const filename = `${kind}.png`;
  const bytes = await readFile(`/tmp/cards/${name}/${filename}`);
  const id = originalId ?? (await upload(token, filename, bytes));
  return readCard(token, id, bytes);
};

const member = async (admin, name, expected) => {
  if (!admin && !(expected?.id && expected.personal && expected.shared)) {
    throw new Error("Missing pre-restore identifiers");
  }
  const credentials = {
    email: `${name}@example.com`,
    password: name === "A" ? process.env.member_a : process.env.member_b,
  };
  const user =
    expected ??
    (await request("POST", "admin/users", admin, {
      ...credentials,
      name,
      shouldChangePassword: false,
      notify: false,
      isAdmin: false,
    }));
  const { accessToken: token } = await request(
    "POST",
    "auth/login",
    undefined,
    credentials
  );
  const [personal, shared] = await Promise.all([
    loadCard(token, name, "private", expected?.personal),
    loadCard(token, name, "shared", expected?.shared),
  ]);
  return { id: user.id, token, personal, shared };
};

const download = async (viewer, card) => {
  const bytes = await request("GET", card.path, viewer.token);
  const visible = await preview(viewer.token, card.previewPath, 0);
  if (!card.previewBytes.equals(visible)) {
    throw new Error("Preview differs from the owner's copy");
  }
  if (!card.bytes.equals(bytes)) {
    throw new Error("Original differs from the uploaded card");
  }
  return bytes;
};
const denied = (viewer, path) =>
  request("GET", path, viewer.token, undefined, [400, 403, 404]);

const hidden = async (viewer, card) => {
  await denied(viewer, card.path);
  await denied(viewer, card.previewPath);
};

const checkLibraries = async (viewer, other, invited) => {
  // Both accounts uploaded a private.png, so an empty result also fails.
  const { assets } = await request("POST", "search/metadata", viewer.token, {
    filter: { originalFileName: { endsWith: "private.png" } },
  });
  if (
    assets.items.length !== 1 ||
    assets.items[0].id !== viewer.personal.id ||
    assets.nextCursor
  ) {
    throw new Error("Private search must return only the viewer's own card");
  }
  await download(viewer, viewer.personal);
  await download(viewer, viewer.shared);
  await hidden(viewer, other.personal);
  return invited
    ? download(viewer, other.shared)
    : hidden(viewer, other.shared);
};

const contribute = async (memberAccount, path) => {
  const [result] = await request("PUT", `${path}/assets`, memberAccount.token, {
    ids: [memberAccount.shared.id],
  });
  if (!result.success) {
    throw new Error("Album contribution failed");
  }
};

const verifyAlbum = async (a, b, albumId) => {
  const path = `albums/${albumId}`;
  const shared = await request("GET", path, b.token);
  if (shared.id !== albumId || shared.assetCount !== 2) {
    throw new Error("Expected both contributed cards");
  }
  await checkLibraries(a, b, true);
  await checkLibraries(b, a, true);
};

const ids = (person) => ({
  id: person.id,
  personal: person.personal.id,
  shared: person.shared.id,
});

const exerciseLibraries = async (admin) => {
  const [a, b] = await Promise.all([member(admin, "A"), member(admin, "B")]);
  await upload(a.token, "private.png", a.personal.bytes, a.personal.id);
  const album = await request("POST", "albums", a.token, {
    albumName: "Cards",
  });
  const path = `albums/${album.id}`;
  await contribute(a, path);
  await denied(b, path);
  await checkLibraries(a, b, false);
  await checkLibraries(b, a, false);
  await request(
    "POST",
    "shared-links",
    a.token,
    { type: "INDIVIDUAL", assetIds: [a.personal.id] },
    [403, 500]
  );
  await request("PUT", `${path}/users`, a.token, {
    albumUsers: [{ userId: b.id, role: "viewer" }],
  });
  await checkLibraries(b, a, true);
  await request("PUT", `${path}/user/${b.id}`, a.token, { role: "editor" });
  await contribute(b, path);
  await verifyAlbum(a, b, album.id);
  await writeFile(
    "/tmp/expected.json",
    JSON.stringify({ a: ids(a), b: ids(b), albumId: album.id })
  );
};

const signOutOtherDevices = async (token) => {
  await request("DELETE", "sessions", token);
  const sessions = await request("GET", "sessions", token);
  if (sessions.length !== 1 || !sessions[0].current) {
    throw new Error("Expected only the replacement session to remain");
  }
};

// Both logins happen after recovery. No device token leaves this process.
const replaceDevice = async (expected) => {
  const lost = await member(undefined, "B", expected);
  const replacement = await member(undefined, "B", expected);
  await download(lost, lost.personal);
  await download(replacement, replacement.personal);
  await signOutOtherDevices(replacement.token);
  await request("GET", lost.personal.path, lost.token, undefined, [401]);
  await request("GET", lost.personal.previewPath, lost.token, undefined, [401]);
  await download(replacement, replacement.personal);
  console.log(
    "Lost session denied original and preview, replacement retained access"
  );
  return replacement;
};

// Someone may have saved a copy while invited. Importing that copy must
// leave the original URL private and give the new owner a separate asset.
const importSavedCopy = async (owner, formerGuest, albumPath, bytes) => {
  const id = await upload(formerGuest.token, "shared.png", bytes);
  if (id === owner.shared.id || id === formerGuest.shared.id) {
    throw new Error("Saved copy reused an existing photo");
  }
  const copy = await readCard(formerGuest.token, id, bytes);
  await upload(formerGuest.token, "renamed.png", bytes, id);
  await download(formerGuest, copy);
  await hidden(owner, copy);
  await hidden(formerGuest, owner.shared);
  await denied(formerGuest, albumPath);
  await download(formerGuest, formerGuest.shared);
  await download(owner, owner.shared);
  console.log("Upload retries and independent family copies verified");
};

const restoredLibraries = async (admin) => {
  const expected = JSON.parse(await readFile("/tmp/expected.json", "utf-8"));
  const a = await member(undefined, "A", expected.a);
  await signOutOtherDevices(admin);
  await signOutOtherDevices(a.token);
  const b = await replaceDevice(expected.b);
  const path = `albums/${expected.albumId}`;
  await verifyAlbum(a, b, expected.albumId);
  const saved = await download(b, a.shared);
  await request("DELETE", `${path}/user/${b.id}`, a.token);
  await denied(b, path);
  await checkLibraries(b, a, false);
  await hidden(a, b.personal);
  // Finish all recovery checks before attempting any uploads.
  await upload(a.token, "private.png", a.personal.bytes, a.personal.id);
  await download(a, a.personal);
  await importSavedCopy(a, b, path, saved);
  console.log(
    "Private search, previews and originals verified for two non-admin accounts"
  );
};

const owner = { email: "owner@example.com", password: process.env.account };

const control = process.argv[2] === "control";
if (control) {
  await request("POST", "auth/admin-sign-up", undefined, {
    ...owner,
    name: "Owner",
  });
}
const { accessToken } = await request("POST", "auth/login", undefined, owner);
const albumName = "Family";
if (control) {
  const { id } = await request("POST", "albums", accessToken, { albumName });
  const link = await request("POST", "shared-links", accessToken, {
    type: "ALBUM",
    albumId: id,
  });
  await request("DELETE", `shared-links/${link.id}`, accessToken);
  console.log("Control link created and removed");
} else {
  const albums = await request("GET", "albums", accessToken);
  const album = albums.find((item) => item.albumName === albumName);
  await request(
    "POST",
    "shared-links",
    accessToken,
    { type: "ALBUM", albumId: album.id },
    [403, 500]
  );
  if (process.argv[2] === "restored") {
    await restoredLibraries(accessToken);
    console.log("Restored invitation and removal verified");
  } else {
    await exerciseLibraries(accessToken);
    console.log("Link refused and invitation verified");
  }
}
