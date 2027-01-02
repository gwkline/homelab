const CODE_EXTENSION = /\.(?:py|ts|tsx|js|mjs|cjs|sh|bash|rb|go|rs|java|kt)$/iu;

/** Tooling trees and source files are not knowledge documents. */
export const isKnowledgeExcludedPath = (externalId: string): boolean => {
  const path = externalId.replaceAll("\\", "/");
  return (
    path === "tools" ||
    path.startsWith("tools/") ||
    path.includes("/tools/") ||
    CODE_EXTENSION.test(path)
  );
};
