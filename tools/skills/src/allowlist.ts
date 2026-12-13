// The allowlist is a ConfigMap value: blank lines and #-comments are for the
// human editing it, one whitespace-separated path per line for the sync. The
// sorted, de-duplicated result is deliberate: install order and the marker
// must not depend on map iteration or pod restarts.
export const parseAllowlist = (raw: string): readonly string[] => {
  const names = new Set<string>();
  for (const line of raw.split(/\r?\n/u)) {
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    for (const name of line.split(/\s+/u)) {
      if (name !== "") {
        names.add(name);
      }
    }
  }
  return [...names].toSorted();
};

// A name is a relative path inside the skills source. `.` segments, an
// absolute path, a trailing slash or anything outside the shell-safe set can
// only be an attempt to escape the source tree, so it stops the whole sync
// rather than being skipped.
const UNSAFE = /[^A-Za-z0-9._/-]/u;
export const allowlistEntryIsSafe = (name: string): boolean =>
  name !== "" &&
  !name.includes("..") &&
  !name.startsWith("/") &&
  !name.startsWith(".") &&
  !name.endsWith("/") &&
  !UNSAFE.test(name);
