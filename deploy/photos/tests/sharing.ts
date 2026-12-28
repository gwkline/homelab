// Bundled for the disposable server. Never include response bodies in CI logs.
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import {
  Config,
  Console,
  Data,
  Effect,
  FileSystem,
  Redacted,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpMethod, HttpClientResponse } from "effect/http";

class SharingFailure extends Data.TaggedError("SharingFailure")<{
  readonly message: string;
}> {}

const fail = (message: string) => Effect.fail(new SharingFailure({ message }));

const Created = Schema.Struct({ id: Schema.String });
const Login = Schema.Struct({ accessToken: Schema.String });
const Uploaded = Schema.Struct({ id: Schema.String, status: Schema.String });
const Album = Schema.Struct({ id: Schema.String, assetCount: Schema.Int });
const Albums = Schema.Array(
  Schema.Struct({ id: Schema.String, albumName: Schema.String })
);
const Search = Schema.Struct({
  assets: Schema.Struct({
    items: Schema.Array(Created),
    nextCursor: Schema.optional(Schema.NullOr(Schema.Unknown)),
  }),
});
const Contributions = Schema.Array(Schema.Struct({ success: Schema.Boolean }));
const Sessions = Schema.Array(Schema.Struct({ current: Schema.Boolean }));
const PersonIdsSchema = Schema.Struct({
  id: Schema.String,
  personal: Schema.String,
  shared: Schema.String,
});
const Expected = Schema.fromJsonString(
  Schema.Struct({
    a: PersonIdsSchema,
    b: PersonIdsSchema,
    albumId: Schema.String,
  })
);
type PersonIds = typeof PersonIdsSchema.Type;

interface Card {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly previewPath: string;
  readonly previewBytes: Uint8Array;
}
interface Person {
  readonly id: string;
  readonly token: string;
  readonly personal: Card;
  readonly shared: Card;
}

const send = (
  method: HttpMethod.HttpMethod,
  path: string,
  token?: string,
  body?: unknown
) => {
  let request = HttpClientRequest.make(method)(
    `http://127.0.0.1:2283/api/${path}`
  );
  if (token !== undefined) {
    request = HttpClientRequest.bearerToken(request, token);
  }
  if (body instanceof FormData) {
    request = HttpClientRequest.bodyFormData(request, body);
  } else if (body !== undefined) {
    request = HttpClientRequest.bodyJsonUnsafe(request, body);
  }
  return HttpClient.execute(request);
};

const timeout = Effect.timeout("10 seconds");

const expectOk = (
  method: string,
  path: string,
  response: HttpClientResponse.HttpClientResponse
) =>
  response.status >= 200 && response.status < 300
    ? Effect.succeed(response)
    : fail(`Unexpected ${response.status} for ${method} ${path}`);

const call = (
  method: HttpMethod.HttpMethod,
  path: string,
  token?: string,
  body?: unknown
) =>
  send(method, path, token, body).pipe(
    Effect.flatMap((response) => expectOk(method, path, response))
  );

const request = <S extends Schema.Constraint>(
  schema: S,
  method: HttpMethod.HttpMethod,
  path: string,
  token?: string,
  body?: unknown
) =>
  call(method, path, token, body).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    timeout
  );

const command = (
  method: HttpMethod.HttpMethod,
  path: string,
  token?: string,
  body?: unknown
) => call(method, path, token, body).pipe(Effect.asVoid, timeout);

const refused = (
  statuses: readonly number[],
  method: HttpMethod.HttpMethod,
  path: string,
  token: string,
  body?: unknown
) =>
  send(method, path, token, body).pipe(
    Effect.filterOrFail(
      (response) => statuses.includes(response.status),
      (response) =>
        new SharingFailure({
          message: `Unexpected ${response.status} for ${method} ${path}`,
        })
    ),
    Effect.asVoid,
    timeout
  );

const original = (token: string, path: string) =>
  call("GET", path, token).pipe(
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.map((buffer) => Buffer.from(buffer)),
    timeout
  );

// Generation is asynchronous. Prove the owner's preview exists before a
// denial on the same URL can count as evidence of privacy.
const preview = (
  token: string,
  path: string,
  remaining = 150
): ReturnType<typeof original> =>
  Effect.gen(function* previewProgram() {
    const response = yield* send("GET", path, token).pipe(timeout);
    if (response.status === 404 && remaining > 0) {
      yield* Effect.sleep("200 millis");
      return yield* preview(token, path, remaining - 1);
    }
    if (
      response.status !== 200 ||
      !response.headers["content-type"]?.startsWith("image/")
    ) {
      return yield* fail(`Expected preview image, received ${response.status}`);
    }
    const bytes = Buffer.from(yield* response.arrayBuffer.pipe(timeout));
    if (bytes.length === 0) {
      return yield* fail("Empty preview");
    }
    return bytes;
  }).pipe(Effect.scoped);

const readCardFile = (name: string, filename: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs
      .readFile(`/tmp/cards/${name}/${filename}`)
      .pipe(
        Effect.mapError(
          () => new SharingFailure({ message: "Cannot read a test card" })
        )
      )
  );

const upload = Effect.fnUntraced(function* upload(
  token: string,
  filename: string,
  bytes: Uint8Array,
  previousId?: string
) {
  const form = new FormData();
  const timestamp = new Date().toISOString();
  form.set("fileCreatedAt", timestamp);
  form.set("fileModifiedAt", timestamp);
  form.set(
    "assetData",
    new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    filename
  );
  const { id, status } = yield* request(
    Uploaded,
    "POST",
    "assets",
    token,
    form
  );
  if (!id || status !== (previousId ? "duplicate" : "created")) {
    return yield* fail("Unexpected upload result for this library");
  }
  if (previousId && id !== previousId) {
    return yield* fail("Retry returned a different photo");
  }
  return id;
});

const readCard = Effect.fnUntraced(function* readCard(
  token: string,
  id: string,
  bytes: Uint8Array
) {
  const previewPath = `assets/${id}/thumbnail?size=preview`;
  return {
    bytes,
    id,
    path: `assets/${id}/original`,
    previewBytes: yield* preview(token, previewPath),
    previewPath,
  } satisfies Card;
});

const loadCard = Effect.fnUntraced(function* loadCard(
  token: string,
  name: string,
  kind: "private" | "shared",
  originalId?: string
) {
  const filename = `${kind}.png`;
  const bytes = yield* readCardFile(name, filename);
  const id = originalId ?? (yield* upload(token, filename, bytes));
  return yield* readCard(token, id, bytes);
});

const password = (name: "A" | "B") =>
  Config.Redacted(name === "A" ? "member_a" : "member_b").pipe(
    Effect.map(Redacted.value)
  );

const member = Effect.fnUntraced(function* member(
  name: "A" | "B",
  source: { readonly admin: string } | { readonly expected: PersonIds }
) {
  const credentials = {
    email: `${name}@example.com`,
    password: yield* password(name),
  };
  const expected = "expected" in source ? source.expected : undefined;
  const { id } =
    "expected" in source
      ? source.expected
      : yield* request(Created, "POST", "admin/users", source.admin, {
          ...credentials,
          isAdmin: false,
          name,
          notify: false,
          shouldChangePassword: false,
        });
  const { accessToken: token } = yield* request(
    Login,
    "POST",
    "auth/login",
    undefined,
    credentials
  );
  const [personal, shared] = yield* Effect.all(
    [
      loadCard(token, name, "private", expected?.personal),
      loadCard(token, name, "shared", expected?.shared),
    ],
    { concurrency: "unbounded" }
  );
  return { id, personal, shared, token } satisfies Person;
});

const download = Effect.fnUntraced(function* download(
  viewer: Person,
  card: Card
) {
  const bytes = yield* original(viewer.token, card.path);
  const visible = yield* preview(viewer.token, card.previewPath, 0);
  if (!visible.equals(card.previewBytes)) {
    return yield* fail("Preview differs from the owner's copy");
  }
  if (!bytes.equals(card.bytes)) {
    return yield* fail("Original differs from the uploaded card");
  }
  return bytes;
});

const denied = (viewer: Person, path: string) =>
  refused([400, 403, 404], "GET", path, viewer.token);

const hidden = Effect.fnUntraced(function* hidden(viewer: Person, card: Card) {
  yield* denied(viewer, card.path);
  yield* denied(viewer, card.previewPath);
});

const checkLibraries = Effect.fnUntraced(function* checkLibraries(
  viewer: Person,
  other: Person,
  invited: boolean
) {
  // Both accounts uploaded a private.png, so an empty result also fails.
  const { assets } = yield* request(
    Search,
    "POST",
    "search/metadata",
    viewer.token,
    { filter: { originalFileName: { endsWith: "private.png" } } }
  );
  if (
    assets.items.length !== 1 ||
    assets.items[0]?.id !== viewer.personal.id ||
    assets.nextCursor
  ) {
    return yield* fail("Private search must return only the viewer's own card");
  }
  yield* download(viewer, viewer.personal);
  yield* download(viewer, viewer.shared);
  yield* hidden(viewer, other.personal);
  yield* invited
    ? download(viewer, other.shared)
    : hidden(viewer, other.shared);
});

const contribute = Effect.fnUntraced(function* contribute(
  account: Person,
  path: string
) {
  const [result] = yield* request(
    Contributions,
    "PUT",
    `${path}/assets`,
    account.token,
    { ids: [account.shared.id] }
  );
  if (!result?.success) {
    return yield* fail("Album contribution failed");
  }
});

const verifyAlbum = Effect.fnUntraced(function* verifyAlbum(
  a: Person,
  b: Person,
  albumId: string
) {
  const shared = yield* request(Album, "GET", `albums/${albumId}`, b.token);
  if (shared.id !== albumId || shared.assetCount !== 2) {
    return yield* fail("Expected both contributed cards");
  }
  yield* checkLibraries(a, b, true);
  yield* checkLibraries(b, a, true);
});

const ids = (person: Person): PersonIds => ({
  id: person.id,
  personal: person.personal.id,
  shared: person.shared.id,
});

const writeExpected = (text: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs
      .writeFileString("/tmp/expected.json", text)
      .pipe(
        Effect.mapError(
          () => new SharingFailure({ message: "Cannot save expected IDs" })
        )
      )
  );

const readExpected = FileSystem.FileSystem.use((fs) =>
  fs.readFileString("/tmp/expected.json").pipe(
    Effect.mapError(
      () => new SharingFailure({ message: "Missing pre-restore IDs" })
    ),
    Effect.flatMap(Schema.decodeEffect(Expected))
  )
);

const exerciseLibraries = Effect.fnUntraced(function* exerciseLibraries(
  admin: string
) {
  const [a, b] = yield* Effect.all(
    [member("A", { admin }), member("B", { admin })],
    { concurrency: "unbounded" }
  );
  yield* upload(a.token, "private.png", a.personal.bytes, a.personal.id);
  const album = yield* request(Created, "POST", "albums", a.token, {
    albumName: "Cards",
  });
  const path = `albums/${album.id}`;
  yield* contribute(a, path);
  yield* denied(b, path);
  yield* checkLibraries(a, b, false);
  yield* checkLibraries(b, a, false);
  yield* refused([403, 500], "POST", "shared-links", a.token, {
    assetIds: [a.personal.id],
    type: "INDIVIDUAL",
  });
  yield* command("PUT", `${path}/users`, a.token, {
    albumUsers: [{ role: "viewer", userId: b.id }],
  });
  yield* checkLibraries(b, a, true);
  yield* command("PUT", `${path}/user/${b.id}`, a.token, { role: "editor" });
  yield* contribute(b, path);
  yield* verifyAlbum(a, b, album.id);
  yield* writeExpected(
    yield* Schema.encodeEffect(Expected)({
      a: ids(a),
      albumId: album.id,
      b: ids(b),
    })
  );
});

const signOutOtherDevices = Effect.fnUntraced(function* signOut(token: string) {
  yield* command("DELETE", "sessions", token);
  const sessions = yield* request(Sessions, "GET", "sessions", token);
  if (sessions.length !== 1 || !sessions[0]?.current) {
    return yield* fail("Expected only the replacement session to remain");
  }
});

// Both logins happen after recovery. No device token leaves this process.
const replaceDevice = Effect.fnUntraced(function* replaceDevice(
  expected: PersonIds
) {
  const lost = yield* member("B", { expected });
  const replacement = yield* member("B", { expected });
  yield* download(lost, lost.personal);
  yield* download(replacement, replacement.personal);
  yield* signOutOtherDevices(replacement.token);
  yield* refused([401], "GET", lost.personal.path, lost.token);
  yield* refused([401], "GET", lost.personal.previewPath, lost.token);
  yield* download(replacement, replacement.personal);
  yield* Console.log(
    "Lost session denied original and preview, replacement retained access"
  );
  return replacement;
});

// Someone may have saved a copy while invited. Importing that copy must
// leave the original URL private and give the new owner a separate asset.
const importSavedCopy = Effect.fnUntraced(function* importSavedCopy(
  owner: Person,
  formerGuest: Person,
  albumPath: string,
  bytes: Uint8Array
) {
  const id = yield* upload(formerGuest.token, "shared.png", bytes);
  if (id === owner.shared.id || id === formerGuest.shared.id) {
    return yield* fail("Saved copy reused an existing photo");
  }
  const copy = yield* readCard(formerGuest.token, id, bytes);
  yield* upload(formerGuest.token, "renamed.png", bytes, id);
  yield* download(formerGuest, copy);
  yield* hidden(owner, copy);
  yield* hidden(formerGuest, owner.shared);
  yield* denied(formerGuest, albumPath);
  yield* download(formerGuest, formerGuest.shared);
  yield* download(owner, owner.shared);
  yield* Console.log("Upload retries and independent family copies verified");
});

const restoredLibraries = Effect.fnUntraced(function* restoredLibraries(
  admin: string
) {
  const expected = yield* readExpected;
  const [a, b] = yield* Effect.all(
    [
      member("A", { expected: expected.a }).pipe(
        Effect.tap(({ token }) => signOutOtherDevices(token))
      ),
      replaceDevice(expected.b),
      signOutOtherDevices(admin),
    ],
    { concurrency: "unbounded" }
  );
  const path = `albums/${expected.albumId}`;
  yield* verifyAlbum(a, b, expected.albumId);
  const saved = yield* download(b, a.shared);
  yield* command("DELETE", `${path}/user/${b.id}`, a.token);
  yield* denied(b, path);
  yield* checkLibraries(b, a, false);
  yield* hidden(a, b.personal);
  // Finish all recovery checks before attempting any uploads.
  yield* upload(a.token, "private.png", a.personal.bytes, a.personal.id);
  yield* download(a, a.personal);
  yield* importSavedCopy(a, b, path, saved);
  yield* Console.log(
    "Private search, previews and originals verified for two non-admin accounts"
  );
});

const program = Effect.gen(function* sharing() {
  const phase = yield* Schema.decodeUnknownEffect(
    Schema.Literals(["control", "restricted", "restored"])
  )(process.argv[2]);
  const owner = {
    email: "owner@example.com",
    password: Redacted.value(yield* Config.Redacted("account")),
  };
  if (phase === "control") {
    yield* command("POST", "auth/admin-sign-up", undefined, {
      ...owner,
      name: "Owner",
    });
  }
  const { accessToken } = yield* request(
    Login,
    "POST",
    "auth/login",
    undefined,
    owner
  );
  const albumName = "Family";
  if (phase === "control") {
    const { id } = yield* request(Created, "POST", "albums", accessToken, {
      albumName,
    });
    const link = yield* request(Created, "POST", "shared-links", accessToken, {
      albumId: id,
      type: "ALBUM",
    });
    yield* command("DELETE", `shared-links/${link.id}`, accessToken);
    return yield* Console.log("Control link created and removed");
  }
  const albums = yield* request(Albums, "GET", "albums", accessToken);
  const album = albums.find((item) => item.albumName === albumName);
  if (album === undefined) {
    return yield* fail("Control album is missing");
  }
  yield* refused([403, 500], "POST", "shared-links", accessToken, {
    albumId: album.id,
    type: "ALBUM",
  });
  if (phase === "restored") {
    yield* restoredLibraries(accessToken);
    return yield* Console.log("Restored invitation and removal verified");
  }
  yield* exerciseLibraries(accessToken);
  return yield* Console.log("Link refused and invitation verified");
});

// Only the failure's own message or tag is printed: decode and HTTP errors
// can carry response bodies, which hold session tokens.
program.pipe(
  Effect.matchEffect({
    onFailure: (error) =>
      Console.error(
        error._tag === "SharingFailure"
          ? error.message
          : `Sharing check failed: ${error._tag}`
      ).pipe(Effect.as(1)),
    onSuccess: () => Effect.succeed(0),
  }),
  Effect.flatMap((exitCode) =>
    Effect.sync(() => {
      process.exitCode = exitCode;
    })
  ),
  Effect.provide([FetchHttpClient.layer, NodeFileSystem.layer]),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  NodeRuntime.runMain
);
