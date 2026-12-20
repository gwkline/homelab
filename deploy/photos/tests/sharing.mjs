// Executed inside the disposable server. Never include response bodies in CI logs.
import { readFile, writeFile } from "node:fs/promises";

const request = async (method, path, token, body, denied) => {
  const multipart = body instanceof FormData;
  const response = await fetch(`http://127.0.0.1:2283/api/${path}`, {
    method,
    headers: {
      ...(!multipart && { "Content-Type": "application/json" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    ...(body && { body: multipart ? body : JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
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

const loadCard = async (token, name, kind, originalId) => {
  const filename = `${kind}.png`;
  const bytes = await readFile(`/tmp/cards/${name}/${filename}`);
  if (originalId) {
    return { id: originalId, bytes, path: `assets/${originalId}/original` };
  }
  const form = new FormData();
  const timestamp = new Date().toISOString();
  form.set("fileCreatedAt", timestamp);
  form.set("fileModifiedAt", timestamp);
  form.set("assetData", new Blob([bytes], { type: "image/png" }), filename);
  const { id } = await request("POST", "assets", token, form);
  return { id, bytes, path: `assets/${id}/original` };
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
  return {
    id: user.id,
    token,
    personal: await loadCard(token, name, "private", expected?.personal),
    shared: await loadCard(token, name, "shared", expected?.shared),
  };
};

const download = async (viewer, card) => {
  const bytes = await request("GET", card.path, viewer.token);
  if (!card.bytes.equals(bytes)) {
    throw new Error("Original differs from the uploaded card");
  }
};
const denied = (viewer, path) =>
  request("GET", path, viewer.token, undefined, [400, 403, 404]);

const checkLibraries = async (viewer, other, invited) => {
  await download(viewer, viewer.personal);
  await download(viewer, viewer.shared);
  await denied(viewer, other.personal.path);
  return invited
    ? download(viewer, other.shared)
    : denied(viewer, other.shared.path);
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
  const a = await member(admin, "A");
  const b = await member(admin, "B");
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

const restoredLibraries = async () => {
  const expected = JSON.parse(await readFile("/tmp/expected.json", "utf-8"));
  const a = await member(undefined, "A", expected.a);
  const b = await member(undefined, "B", expected.b);
  const path = `albums/${expected.albumId}`;
  await verifyAlbum(a, b, expected.albumId);
  await request("DELETE", `${path}/user/${b.id}`, a.token);
  await denied(b, path);
  await checkLibraries(b, a, false);
  await denied(a, b.personal.path);
  console.log(
    "Private originals and shared bytes verified for two non-admin accounts"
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
    await restoredLibraries();
    console.log("Restored invitation and removal verified");
  } else {
    await exerciseLibraries(accessToken);
    console.log("Link refused and invitation verified");
  }
}
