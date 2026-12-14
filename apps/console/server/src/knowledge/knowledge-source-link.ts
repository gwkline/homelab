import type { KnowledgeHit } from "@homelab/domain/knowledge";

const isRepositoryPart = (part: string | undefined): part is string =>
  part !== undefined && /^[A-Za-z0-9_.-]+$/u.test(part);

const isSafePath = (path: string): boolean => {
  const parts = path.split("/");
  return (
    parts.length > 0 &&
    parts.length <= 64 &&
    parts.every(
      (part) =>
        part.length > 0 && part !== "." && part !== ".." && !part.includes("\\")
    )
  );
};

const canonicalPathMatches = (hit: KnowledgeHit): boolean => {
  if (hit.source.url === null || hit.source.path === null) {
    return false;
  }
  if (!URL.canParse(hit.source.url)) {
    return false;
  }
  const sourceUrl = new URL(hit.source.url);
  const sourceParts = hit.source.sourceId.split("/");
  const pathParts = hit.source.path.split("/");
  const expectedPath = [
    "",
    sourceParts[0],
    sourceParts[1],
    "blob",
    hit.version.commit,
    ...pathParts.map(encodeURIComponent),
  ].join("/");
  return (
    sourceUrl.protocol === "https:" &&
    sourceUrl.hostname === "github.com" &&
    sourceUrl.port === "" &&
    sourceUrl.username === "" &&
    sourceUrl.password === "" &&
    sourceUrl.search === "" &&
    sourceUrl.hash === "" &&
    sourceUrl.pathname === expectedPath &&
    isSafePath(hit.source.path)
  );
};

export const safeGithubHref = (hit: KnowledgeHit): string | null => {
  const { source, version } = hit;
  if (
    source.kind !== "github" ||
    source.url === null ||
    source.path === null ||
    version.commit === null ||
    !/^[a-f0-9]{7,64}$/iu.test(version.commit)
  ) {
    return null;
  }
  const [owner, repository, ...rest] = source.sourceId.split("/");
  if (
    rest.length > 0 ||
    !isRepositoryPart(owner) ||
    !isRepositoryPart(repository) ||
    !canonicalPathMatches(hit)
  ) {
    return null;
  }
  return source.url;
};
