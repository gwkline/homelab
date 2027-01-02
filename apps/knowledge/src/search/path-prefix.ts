/** True when `path` is exactly a prefix or sits under it as a directory. */
export const pathMatchesPrefixes = (
  path: string,
  prefixes: readonly string[]
): boolean => {
  if (prefixes.length === 0) {
    return true;
  }
  return prefixes.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
};

export const escapeLikePrefix = (prefix: string): string =>
  prefix.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
