// Executed inside the disposable server. Never include response bodies in CI logs.
import { randomUUID } from "node:crypto";

const request = async (method, path, token, body, denied) => {
  const response = await fetch(`http://127.0.0.1:2283/api/${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    ...(body && { body: JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (denied?.includes(response.status)) {
    return;
  }
  if (denied || !response.ok) {
    throw new Error(`Unexpected ${response.status} for ${method} ${path}`);
  }
  return response.status === 204 ? undefined : response.json();
};

const owner = { email: "owner@example.com", password: process.env.account };
const guest = { email: "guest@example.com", password: randomUUID() };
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
  const path = `albums/${album.id}`;
  await request(
    "POST",
    "shared-links",
    accessToken,
    { type: "ALBUM", albumId: album.id },
    [403, 500]
  );
  const user = await request("POST", "admin/users", accessToken, {
    ...guest,
    name: "Guest",
    shouldChangePassword: false,
    notify: false,
  });
  const login = await request("POST", "auth/login", undefined, guest);
  const checkPrivate = () =>
    request("GET", path, login.accessToken, undefined, [400, 403, 404]);
  await checkPrivate();
  await request("PUT", `${path}/users`, accessToken, {
    albumUsers: [{ userId: user.id, role: "viewer" }],
  });
  const shared = await request("GET", path, login.accessToken);
  if (shared.id !== album.id) {
    throw new Error("Invitation did not grant access to the expected album");
  }
  await request("DELETE", `${path}/user/${user.id}`, accessToken);
  await checkPrivate();
  console.log("Link refused, invitation and removal verified");
}
